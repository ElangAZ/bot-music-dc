const https = require("node:https");
const { Agent } = require("undici");
const { Ytdl } = require("@distube/ytdl-core");
const { Readable } = require("node:stream");
const { validateAudioUrl, readConfig } = require("./config");

const config = readConfig(process.env);

const YOUTUBE_MAX_RESPONSE_HEADER_SIZE = 64 * 1024;
const youtubeFetchDispatcher = new Agent({
  maxHeaderSize: YOUTUBE_MAX_RESPONSE_HEADER_SIZE
});

function fetchYouTubePage(url, options = {}) {
  return fetch(url, { ...options, dispatcher: youtubeFetchDispatcher });
}

function installYouTubeHeaderLimit(httpsModule) {
  const originalRequest = httpsModule.request;
  httpsModule.request = function requestWithYouTubeHeaderLimit(options, ...args) {
    const hostname = options?.hostname || options?.host;
    if (hostname === "www.youtube.com") {
      options = { ...options, maxHeaderSize: YOUTUBE_MAX_RESPONSE_HEADER_SIZE };
    }
    return originalRequest.call(this, options, ...args);
  };
}

installYouTubeHeaderLimit(https);

const ytSearch = require("yt-search");
const ytdl = new Ytdl();
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const MAX_SOUND_CLOUD_PLAYLIST_TRACKS = 100;

function isSoundCloudUrl(value) {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === "snd.sc" || hostname === "soundcloud.com" || hostname.endsWith(".soundcloud.com");
  } catch {
    return false;
  }
}

function createSoundCloudAdapter(play, fetchImpl = fetch) {
  let clientIdPromise = null;

  function initialize() {
    if (!clientIdPromise) {
      clientIdPromise = (async () => {
        const clientId = await play.getFreeClientID();
        await play.setToken({ soundcloud: { client_id: clientId } });
        return clientId;
      })().catch((error) => {
        clientIdPromise = null;
        throw error;
      });
    }
    return clientIdPromise;
  }

  async function resolveShortUrl(url) {
    const parsedUrl = new URL(url);
    if (parsedUrl.hostname.toLowerCase() !== "on.soundcloud.com") return url;

    const response = await fetchImpl(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(10_000)
    });
    await response.body?.cancel();
    if (!response.ok || !isSoundCloudUrl(response.url) || new URL(response.url).hostname === parsedUrl.hostname) {
      throw new Error("Link pendek SoundCloud tidak dapat diarahkan ke track atau playlist publik.");
    }
    return response.url;
  }

  async function fetchSoundCloudJson(url) {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`SoundCloud API mengembalikan HTTP ${response.status}.`);
    }
    return response.json();
  }

  function toTrack(info, requester, playlist = null) {
    const duration = info.durationInSec || Math.floor((info.durationInMs || 0) / 1000);
    const track = {
      title: info.name || "SoundCloud Track",
      artist: info.user?.name || "",
      source: "soundcloud",
      url: info.permalink || info.url,
      duration,
      durationFormatted: formatDuration(duration),
      thumbnail: info.thumbnail || null,
      requester
    };
    if (playlist) {
      track.isPlaylist = true;
      track.playlistTitle = playlist.title;
      track.playlistUrl = playlist.url;
      track.playlistIndex = playlist.index;
      track.playlistTotal = playlist.total;
      track.playlistAdded = playlist.added;
    }
    Object.defineProperty(track, "soundCloudInfo", { value: info });
    return track;
  }

  async function resolveSystemPlaylist(url, clientId, requester) {
    const resolveUrl = new URL("https://api-v2.soundcloud.com/resolve");
    resolveUrl.searchParams.set("url", url);
    resolveUrl.searchParams.set("client_id", clientId);
    const playlist = await fetchSoundCloudJson(resolveUrl);
    if (playlist.kind !== "system-playlist") return null;

    const entries = (playlist.tracks || [])
      .filter((entry) => entry?.kind === "track" && entry.id)
      .slice(0, MAX_SOUND_CLOUD_PLAYLIST_TRACKS);
    if (entries.length === 0) {
      throw new Error("Mix SoundCloud ini tidak memiliki track yang bisa diputar.");
    }

    const resolvedById = new Map();
    for (let offset = 0; offset < entries.length; offset += 50) {
      const batch = entries.slice(offset, offset + 50);
      const tracksUrl = new URL("https://api-v2.soundcloud.com/tracks");
      tracksUrl.searchParams.set("ids", batch.map((entry) => entry.id).join(","));
      tracksUrl.searchParams.set("client_id", clientId);
      const tracks = await fetchSoundCloudJson(tracksUrl);
      for (const track of Array.isArray(tracks) ? tracks : tracks.collection || []) {
        if (track?.kind === "track" && track.media?.transcodings?.length) {
          resolvedById.set(String(track.id), track);
        }
      }
    }

    const playableTracks = entries
      .map((entry) => resolvedById.get(String(entry.id)))
      .filter(Boolean);
    if (playableTracks.length === 0) {
      throw new Error("Mix SoundCloud ini tidak memiliki track publik yang bisa diputar.");
    }

    const total = playlist.tracks.length;
    const added = playableTracks.length;
    return playableTracks.map((track, index) => toTrack(
      new play.SoundCloudTrack(track),
      requester,
      {
        title: playlist.title || "SoundCloud Mix",
        url: playlist.permalink_url || playlist.permalink || url,
        index: index + 1,
        total,
        added
      }
    ));
  }

  async function streamFromInfo(info) {
    const formats = Array.isArray(info.formats)
      ? info.formats.filter((format) => format.format?.protocol === "hls")
      : [];
    const errors = [];
    const qualities = formats.length > 1
      ? Array.from({ length: formats.length }, (_, index) => formats.length - index - 1)
      : [undefined];
    for (const quality of qualities) {
      try {
        const result = quality === undefined
          ? await play.stream_from_info(info)
          : await play.stream_from_info(info, { quality });
        try {
          const inputUrl = new URL(result.url);
          if (inputUrl.protocol !== "https:") {
            throw new Error("SoundCloud returned a non-HTTPS audio URL.");
          }
          return { inputUrl: inputUrl.toString(), type: result.type };
        } finally {
          result.stream.destroy();
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    throw new Error(`SoundCloud tidak menyediakan stream yang dapat diputar (${errors.join("; ")}).`);
  }

  return {
    async resolve(url, requester) {
      const clientId = await initialize();
      const resolvedUrl = await resolveShortUrl(url);
      const type = await play.so_validate(resolvedUrl);
      if (type !== "track" && type !== "playlist") {
        const systemPlaylist = await resolveSystemPlaylist(resolvedUrl, clientId, requester);
        if (systemPlaylist) return systemPlaylist;
        throw new Error("Link ini bukan track atau playlist SoundCloud publik yang didukung.");
      }

      const info = await play.soundcloud(resolvedUrl);
      if (info?.type === "track") return toTrack(info, requester);
      if (!info || info.type !== "playlist") {
        throw new Error("Link ini bukan track atau playlist SoundCloud.");
      }

      const playlistTracks = await info.all_tracks();
      const playableTracks = playlistTracks
        .filter((track) => track?.type === "track" && track.formats?.length)
        .slice(0, MAX_SOUND_CLOUD_PLAYLIST_TRACKS);
      if (playableTracks.length === 0) {
        throw new Error("Playlist SoundCloud ini tidak memiliki track publik yang bisa diputar.");
      }
      const total = info.tracksCount || playlistTracks.length;
      const added = playableTracks.length;
      return playableTracks.map((track, index) => toTrack(track, requester, {
        title: info.name || "SoundCloud Mix",
        url: resolvedUrl,
        index: index + 1,
        total,
        added
      }));
    },
    async stream(trackOrUrl) {
      await initialize();
      const info = typeof trackOrUrl === "string"
        ? await play.soundcloud(trackOrUrl)
        : trackOrUrl;
      return streamFromInfo(info);
    }
  };
}

let soundCloudAdapter;
function getSoundCloudAdapter() {
  if (!soundCloudAdapter) soundCloudAdapter = createSoundCloudAdapter(require("play-dl"));
  return soundCloudAdapter;
}

function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return "00:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, "0")}:${remMins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${remMins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

function parseYouTubeDurationSeconds(duration = "") {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(duration);
  if (!match) return 0;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}

function extractYouTubeText(value) {
  if (typeof value === "string") return value;
  return value?.simpleText || (value?.runs || []).map((run) => run.text || "").join("");
}

function parseClockDuration(duration = "") {
  const parts = duration.split(":").map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !Number.isInteger(part) || part < 0)) return 0;
  return parts.reduce((seconds, part) => seconds * 60 + part, 0);
}

async function getYouTubeVideoDetails(videoIds, fallbackDetails = new Map()) {
  const details = new Map(fallbackDetails);
  const uniqueIds = [...new Set(videoIds.filter(Boolean))];
  if (config.youtubeApiKey) {
    for (let offset = 0; offset < uniqueIds.length; offset += 50) {
      const ids = uniqueIds.slice(offset, offset + 50);
      try {
        const url = new URL("https://www.googleapis.com/youtube/v3/videos");
        url.searchParams.set("part", "snippet,contentDetails");
        url.searchParams.set("id", ids.join(","));
        url.searchParams.set("key", config.youtubeApiKey);
        const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) {
          console.warn(`YouTube Data API playlist video metadata failed (HTTP ${response.status}).`);
          continue;
        }

        const json = await response.json();
        for (const item of json.items || []) {
          if (!item.id || !item.snippet?.title) continue;
          const seconds = parseYouTubeDurationSeconds(item.contentDetails?.duration);
          const thumbnails = item.snippet.thumbnails || {};
          details.set(item.id, {
            title: item.snippet.title,
            seconds,
            durationFormatted: formatDuration(seconds),
            thumbnail: thumbnails.maxres?.url || thumbnails.high?.url || thumbnails.medium?.url || thumbnails.default?.url || null
          });
        }
      } catch (error) {
        console.warn(`YouTube Data API playlist video metadata error: ${error.message}`);
      }
    }
  }

  return details;
}

async function getYouTubeVideoInfo(videoId) {
  if (config.youtubeApiKey) {
    try {
      const response = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(config.youtubeApiKey)}`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (!response.ok) {
        console.warn(`YouTube Data API metadata failed (${response.status}); falling back to yt-search.`);
      } else {
        const item = (await response.json()).items?.[0];
        if (item?.snippet?.title) {
          const seconds = parseYouTubeDurationSeconds(item.contentDetails?.duration);
          const thumbnails = item.snippet.thumbnails || {};
          return {
            title: item.snippet.title,
            seconds,
            timestamp: formatDuration(seconds),
            thumbnail: thumbnails.maxres?.url || thumbnails.high?.url || thumbnails.medium?.url || thumbnails.default?.url
          };
        }
        console.warn("YouTube Data API returned no video metadata; falling back to yt-search.");
      }
    } catch (error) {
      console.warn(`YouTube Data API metadata error; falling back to yt-search: ${error.message}`);
    }
  }
  return ytSearch({ videoId });
}

/**
 * Ekstraksi video ID dari berbagai format URL YouTube
 */
function extractYouTubeId(urlStr) {
  try {
    const url = new URL(urlStr);
    if (url.hostname === "youtu.be") {
      return url.pathname.slice(1).split("/")[0] || null;
    }
    if (url.hostname.includes("youtube.com")) {
      if (url.pathname.startsWith("/shorts/")) {
        return url.pathname.split("/")[2] || null;
      }
      return url.searchParams.get("v") || null;
    }
  } catch {
    const match = urlStr.match(/(?:youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/);
    return (match && match[1].length === 11) ? match[1] : null;
  }
  return null;
}

/**
 * Mengambil metadata lagu dari Deezer API (Super cepat ~100-200ms)
 */
async function searchDeezer(query) {
  try {
    const res = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=1`, {
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json.data?.[0] || null;
  } catch {
    return null;
  }
}

/**
 * Ambil & cache Spotify access token via client_credentials.
 * Token valid 1 jam, cache sampai 59 menit.
 */
let spotifyAccessToken = null;
let spotifyTokenExpiresAt = 0;

function extractSpotifyEmbedMetadata(html) {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) return null;

  const root = JSON.parse(match[1]);
  const entity = root.props?.pageProps?.state?.data?.entity;
  if (entity?.type !== "track") return null;

  return {
    name: entity.name || entity.title || "",
    artists: (entity.artists || []).map((artist) => artist.name).filter(Boolean),
    duration: Number(entity.duration) || 0
  };
}

function isSpotifyShortHost(hostname = "") {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  return lower === "spotify.link" || lower === "spoti.fi";
}

function isSpotifyHost(hostname = "") {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  return lower === "spotify.com" || lower.endsWith(".spotify.com") || isSpotifyShortHost(lower);
}

function stripWrappedUrl(value = "") {
  const trimmed = String(value || "").trim();
  return trimmed.startsWith("<") && trimmed.endsWith(">")
    ? trimmed.slice(1, -1).trim()
    : trimmed;
}

function parseSpotifyTarget(input) {
  const cleaned = stripWrappedUrl(input);
  const uriMatch = cleaned.match(/^spotify:(playlist|album|track|episode|show):([a-zA-Z0-9]+)$/i);
  if (uriMatch) {
    const type = uriMatch[1].toLowerCase();
    const id = uriMatch[2];
    return {
      type,
      id,
      canonicalUrl: `https://open.spotify.com/${type}/${id}`
    };
  }

  const urlMatch = cleaned.match(
    /open\.spotify\.com\/(?:intl-[\w-]+\/)?(?:embed\/)?(?:user\/[^/?#]+\/)?(playlist|album|track|episode|show)\/([a-zA-Z0-9]+)/i
  );
  if (urlMatch) {
    const type = urlMatch[1].toLowerCase();
    const id = urlMatch[2];
    return {
      type,
      id,
      canonicalUrl: `https://open.spotify.com/${type}/${id}`
    };
  }

  return null;
}

async function resolveSpotifyShortUrl(url, fetchImpl = fetch) {
  const cleaned = stripWrappedUrl(url);
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return cleaned;
  }

  if (!isSpotifyShortHost(parsed.hostname)) return cleaned;

  const response = await fetchImpl(cleaned, {
    redirect: "follow",
    signal: AbortSignal.timeout(8000)
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`Link pendek Spotify gagal dibuka (${response.status}).`);
  }
  const resolved = response.url || cleaned;
  const resolvedHost = new URL(resolved).hostname;
  if (!isSpotifyHost(resolvedHost) || isSpotifyShortHost(resolvedHost)) {
    throw new Error("Link pendek Spotify tidak mengarah ke halaman Spotify yang valid.");
  }
  return resolved;
}

function extractSpotifyEmbedCover(entity) {
  return (
    entity?.coverArt?.sources?.[0]?.url ||
    entity?.visualIdentity?.image?.[1]?.url ||
    entity?.visualIdentity?.image?.[0]?.url ||
    null
  );
}

function extractSpotifyEmbedCollectionTracks(html, url, requester) {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) return [];

  const root = JSON.parse(match[1]);
  const entity = root.props?.pageProps?.state?.data?.entity;
  if (!["playlist", "album"].includes(entity?.type) || !Array.isArray(entity.trackList)) return [];

  const target = parseSpotifyTarget(url);
  const collectionType = target?.type || entity.type;
  const collectionId = target?.id || entity.id;
  const playlistTitle = entity.name || entity.title || (collectionType === "album" ? "Spotify Album" : "Spotify Playlist");
  const playlistUrl = collectionId
    ? `https://open.spotify.com/${collectionType}/${collectionId}`
    : url;
  const coverThumbnail = extractSpotifyEmbedCover(entity);
  const entries = entity.trackList
    .filter((entry) => entry?.entityType === "track" && entry.isPlayable !== false && entry.title)
    .slice(0, 100);
  const total = entity.trackList.filter((entry) => entry?.entityType === "track").length;
  const added = entries.length;

  return entries.map((entry, index) => {
    const trackId = entry.uri?.match(/^spotify:track:([a-zA-Z0-9]+)$/)?.[1];
    const rawArtist = entry.subtitle || (entry.artists || []).map((a) => a.name).filter(Boolean).join(", ");
    const artist = String(rawArtist || "").replace(/\u00a0/g, " ").trim();
    const duration = Math.floor((Number(entry.duration) || 0) / 1000);
    return {
      title: artist ? `${artist} - ${entry.title}` : entry.title,
      trackName: entry.title,
      query: `${artist ? `${artist} ` : ""}${entry.title} official audio`,
      artist,
      source: "spotify",
      url: trackId ? `https://open.spotify.com/track/${trackId}` : playlistUrl,
      duration,
      durationFormatted: formatDuration(duration),
      thumbnail: coverThumbnail,
      requester,
      isPlaylist: true,
      playlistTitle,
      playlistUrl,
      playlistIndex: index + 1,
      playlistTotal: total,
      playlistAdded: added
    };
  });
}

async function getSpotifyEmbedCollectionTracks(url, requester, fetchImpl = fetch) {
  const target = parseSpotifyTarget(url);
  if (!target || !["playlist", "album"].includes(target.type)) return [];

  const response = await fetchImpl(`https://open.spotify.com/embed/${target.type}/${target.id}`, {
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) {
    throw new Error(`Spotify embed playlist metadata gagal (${response.status}).`);
  }
  return extractSpotifyEmbedCollectionTracks(await response.text(), target.canonicalUrl, requester);
}

async function getSpotifyEmbedMetadata(url, fetchImpl = fetch) {
  const target = parseSpotifyTarget(url);
  if (!target || target.type !== "track") return null;

  const response = await fetchImpl(`https://open.spotify.com/embed/track/${target.id}`, {
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) {
    throw new Error(`Spotify embed metadata gagal (${response.status}).`);
  }
  return extractSpotifyEmbedMetadata(await response.text());
}

function getSpotifyYouTubeMatch(videos, track) {
  const normalizeTokens = (value) => String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((token) => token && ![
      "official", "audio", "video", "lyrics", "lyric", "visualizer", "topic",
      "vevo", "hd", "4k"
    ].includes(token));
  const artistTokens = normalizeTokens(track.artist);
  const trackName = track.trackName || (
    track.artist && track.title.startsWith(`${track.artist} - `)
      ? track.title.slice(track.artist.length + 3)
      : track.title
  );
  const titleTokens = [...new Set(normalizeTokens(trackName))];
  if (titleTokens.length === 0) return null;

  const variantTokens = new Set([
    "cover", "live", "remix", "remixed", "sped", "slowed", "nightcore",
    "karaoke", "instrumental", "bootleg"
  ]);
  let best = null;
  for (const video of videos || []) {
    const videoTitleTokens = normalizeTokens(video.title);
    const candidateTokens = new Set([
      ...videoTitleTokens,
      ...normalizeTokens(video.author?.name || video.author)
    ]);
    const titleMatches = titleTokens.filter((token) => candidateTokens.has(token)).length;
    const titleCoverage = titleMatches / titleTokens.length;
    const artistMatches = artistTokens.filter((token) => candidateTokens.has(token)).length;
    const artistCoverage = artistTokens.length ? artistMatches / artistTokens.length : 0;
    const seconds = Number(video.seconds) || 0;
    const durationDifference = track.duration && seconds
      ? Math.abs(track.duration - seconds)
      : null;
    const durationScore = durationDifference === null
      ? 0
      : Math.max(0, 1 - durationDifference / Math.max(12, track.duration * 0.25));
    const hasUnexpectedVersion = [...variantTokens].some((token) =>
      videoTitleTokens.includes(token) && !titleTokens.includes(token)
    );

    if (titleCoverage < 0.6) continue;
    if (
      artistTokens.length > 0 &&
      artistCoverage < 0.34 &&
      !(titleCoverage >= 0.9 && durationDifference !== null && durationDifference <= 8)
    ) continue;

    const score = titleCoverage * 0.6 + artistCoverage * 0.3 + durationScore * 0.1 -
      (hasUnexpectedVersion ? 0.25 : 0);
    if (!best || score > best.score) best = { video, score };
  }

  return best && best.score >= 0.58 ? best.video : null;
}

function getSpotifyYouTubeSearchQueries(track) {
  const clean = (value) => String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/[,&]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const artist = clean(track.artist);
  const trackName = clean(track.trackName || (
    track.artist && track.title.startsWith(`${track.artist} - `)
      ? track.title.slice(track.artist.length + 3)
      : track.title
  ));
  const queries = [
    track.query,
    `${artist} ${trackName} official audio`,
    `${trackName} ${artist}`
  ]
    .map((query) => String(query || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  return [...new Map(queries.map((query) => [query.toLowerCase(), query])).values()];
}

async function searchYouTubeWithApi(query) {
  if (!config.youtubeApiKey) return { videos: [] };
  const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
  searchUrl.searchParams.set("part", "snippet");
  searchUrl.searchParams.set("type", "video");
  searchUrl.searchParams.set("maxResults", "5");
  searchUrl.searchParams.set("q", query);
  searchUrl.searchParams.set("key", config.youtubeApiKey);

  const response = await fetch(searchUrl, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return { videos: [] };

  const json = await response.json();
  const items = (json.items || []).filter((item) => item?.id?.videoId);
  const details = await getYouTubeVideoDetails(items.map((item) => item.id.videoId));

  return {
    videos: items.map((item) => {
      const videoId = item.id.videoId;
      const detail = details.get(videoId);
      const thumbnails = item.snippet?.thumbnails || {};
      return {
        title: detail?.title || item.snippet?.title || query,
        author: { name: item.snippet?.channelTitle || "" },
        seconds: detail?.seconds || 0,
        timestamp: detail?.durationFormatted || "00:00",
        thumbnail: detail?.thumbnail || thumbnails.high?.url || thumbnails.default?.url || null,
        url: `https://www.youtube.com/watch?v=${videoId}`
      };
    })
  };
}

async function findSpotifyYouTubeMatch(track, search = ytSearch) {
  const queries = getSpotifyYouTubeSearchQueries(track);
  for (const query of queries) {
    try {
      const results = await search(query);
      const match = getSpotifyYouTubeMatch(results?.videos, track);
      if (match) return match;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`Pencarian YouTube untuk "${query}" gagal:`, msg);
    }
  }

  if (search === ytSearch && config.youtubeApiKey && queries.length > 0) {
    try {
      const apiResults = await searchYouTubeWithApi(queries[0]);
      const match = getSpotifyYouTubeMatch(apiResults?.videos, track);
      if (match) return match;
    } catch (error) {
      console.warn("YouTube Data API fallback search gagal:", error.message);
    }
  }

  return null;
}

async function getSpotifyAccessToken() {
  if (spotifyAccessToken && Date.now() < spotifyTokenExpiresAt) {
    return spotifyAccessToken;
  }
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${config.spotifyClientId}:${config.spotifyClientSecret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Spotify token gagal (${res.status}): ${text.slice(0, 200)}`);
  }
  const json = await res.json();
  spotifyAccessToken = json.access_token;
  spotifyTokenExpiresAt = Date.now() + ((json.expires_in || 3600) - 60) * 1000;
  return spotifyAccessToken;
}

/**
 * Resolves playlist YouTube (list=xxx) via YouTube Data API v3.
 * Butuh YOUTUBE_API_KEY di .env. Mengembalikan daftar track object (maks sesuai MAX).
 * Fallback: scrape HTML (untuk playlist yang video-nya di-render awal).
 */
function extractYouTubePlaylistId(url) {
  try {
    const parsedUrl = new URL(url);
    const hostname = parsedUrl.hostname.toLowerCase();
    if (
      hostname !== "youtube.com" &&
      !hostname.endsWith(".youtube.com") &&
      hostname !== "youtu.be"
    ) {
      return null;
    }

    const playlistId = parsedUrl.searchParams.get("list");
    return playlistId && /^[A-Za-z0-9_-]{10,}$/.test(playlistId) ? playlistId : null;
  } catch {
    return null;
  }
}

/**
 * Ambil judul & total lagu playlist dari YouTube Data API v3.
 * Mengembalikan null kalau API key tidak ada / gagal.
 */
async function getYouTubePlaylistMeta(playlistId) {
  if (!config.youtubeApiKey) return null;
  try {
    const res = await fetch(
      `https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&id=${encodeURIComponent(playlistId)}&key=${encodeURIComponent(config.youtubeApiKey)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const item = json.items?.[0];
    if (!item) return null;
    return {
      title: item.snippet?.title || "YouTube Playlist",
      totalCount: Number(item.contentDetails?.itemCount || 0)
    };
  } catch {
    return null;
  }
}

/** Walk JSON rekursif untuk mencari renderer/token di data internal YouTube. */
function walkYoutubeJson(node, cb) {
  if (Array.isArray(node)) { node.forEach((x) => walkYoutubeJson(x, cb)); return; }
  if (!node || typeof node !== "object") return;
  cb(node);
  for (const key of Object.keys(node)) walkYoutubeJson(node[key], cb);
}

function extractYouTubePlaylistPage(html) {
  const initMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!initMatch) return { title: "", videos: [] };

  let data;
  try {
    data = JSON.parse(initMatch[1]);
  } catch (error) {
    console.warn(`YouTube playlist page metadata could not be parsed: ${error.message}`);
    return { title: "", videos: [] };
  }

  const videos = new Map();
  let title = "";
  walkYoutubeJson(data, (node) => {
    title ||= extractYouTubeText(node.playlistMetadataRenderer?.title)
      || extractYouTubeText(node.playlistSidebarPrimaryInfoRenderer?.title)
      || extractYouTubeText(node.playlistPanelRenderer?.title);

    const renderer = node.playlistPanelVideoRenderer || node.playlistVideoRenderer;
    if (!renderer?.videoId || videos.has(renderer.videoId)) return;
    const thumbnails = renderer.thumbnail?.thumbnails || [];
    videos.set(renderer.videoId, {
      id: renderer.videoId,
      title: extractYouTubeText(renderer.title),
      duration: parseClockDuration(extractYouTubeText(renderer.lengthText)),
      thumbnail: thumbnails[thumbnails.length - 1]?.url || null
    });
  });
  return { title, videos: [...videos.values()] };
}

/**
 * Ambil isi playlist Mix (RD...) dari halaman watch + continuation internal YouTube.
 * Endpoint playlistItems API v3 mengembalikan daftar generik untuk Mix, jadi ini diprioritaskan.
 */
async function resolveYouTubeMix(playlistId, requester, maxTracks = 100) {
  if (!/^RD[A-Za-z0-9_-]{11}$/.test(playlistId)) return null;
  const videoId = playlistId.slice(2);
  const pageUrl = `https://www.youtube.com/watch?v=${videoId}&list=${playlistId}&hl=en&gl=ID`;
  try {
    const res = await fetchYouTubePage(pageUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
        Cookie: "CONSENT=YES+; SOCS=CAI"
      },
      signal: AbortSignal.timeout(12000)
    });
    const html = await res.text();
    const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
    const verMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
    const initMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
    if (!keyMatch || !initMatch) return null;

    const data = JSON.parse(initMatch[1]);
    const seen = new Map();
    const tokens = [];
    let panelTitle = "";

    function collect(node) {
      walkYoutubeJson(node, (n) => {
        const v = n.playlistPanelVideoRenderer || n.playlistVideoRenderer;
        if (v?.videoId) {
          const thumbnails = v.thumbnail?.thumbnails || [];
          const title = extractYouTubeText(v.title);
          if (!seen.has(v.videoId)) {
            seen.set(v.videoId, {
              id: v.videoId,
              title,
              duration: parseClockDuration(extractYouTubeText(v.lengthText)),
              thumbnail: thumbnails[thumbnails.length - 1]?.url || null
            });
          }
        }
        if (n.playlistPanelRenderer?.title) {
          const t = (n.playlistPanelRenderer.title.runs || []).map((r) => r.text).join("");
          if (t) panelTitle = t;
        }
        if (n.continuationCommand?.token) tokens.push(n.continuationCommand.token);
        if (n.continuationEndpoint?.continuationCommand?.token) tokens.push(n.continuationEndpoint.continuationCommand.token);
      });
    }

    collect(data);
    const version = verMatch ? verMatch[1] : "2.20240101.00.00";
    const key = keyMatch[1];
    let token = [...new Set(tokens)][0] || null;

    // Ambil halaman lanjutan (jika ada) sampai maxTracks terpenuhi
    for (let page = 0; page < 5 && token && seen.size < maxTracks; page += 1) {
      try {
        const contRes = await fetchYouTubePage(`https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(key)}&prettyPrint=false`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
            "X-YouTube-Client-Name": "1",
            "X-YouTube-Client-Version": version
          },
          body: JSON.stringify({
            context: { client: { clientName: "WEB", clientVersion: version, hl: "en", gl: "ID" } },
            continuation: token
          }),
          signal: AbortSignal.timeout(12000)
        });
        if (!contRes.ok) break;
        collect(await contRes.json());
        const nextToken = [...new Set(tokens)].find((t) => t !== token);
        token = nextToken || null;
      } catch {
        break;
      }
    }

    const all = [...seen.values()];
    if (all.length === 0) return null;
    const limited = all.slice(0, maxTracks);
    const fallbackDetails = new Map(limited.map((item) => [item.id, {
      title: item.title,
      seconds: item.duration,
      thumbnail: item.thumbnail
    }]));
    const details = await getYouTubeVideoDetails(limited.map((item) => item.id), fallbackDetails);
    const title = panelTitle || (await getYouTubePlaylistMeta(playlistId))?.title || "YouTube Mix";
    const playlistUrl = `https://www.youtube.com/playlist?list=${playlistId}`;
    return limited.map((item, index) => {
      const metadata = details.get(item.id);
      const trackTitle = item.title && item.title !== "YouTube Video"
        ? item.title
        : metadata?.title || item.title || "YouTube Video";
      const duration = item.duration || metadata?.seconds || 0;
      return {
        title: trackTitle,
        source: "youtube",
        url: `https://www.youtube.com/watch?v=${item.id}`,
        duration,
        durationFormatted: formatDuration(duration),
        thumbnail: metadata?.thumbnail || item.thumbnail || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
        requester,
        isPlaylist: true,
        playlistTitle: title,
        playlistUrl,
        playlistTotal: all.length,
        playlistAdded: limited.length,
        playlistIndex: index + 1
      };
    });
  } catch (err) {
    console.warn("Resolve YouTube Mix gagal:", err.message);
    return null;
  }
}

async function resolveYouTubePlaylist(url, requester, maxTracks = 100) {
  const playlistId = extractYouTubePlaylistId(url);
  if (!playlistId) return null;

  // Mix (RD...) harus diambil dari halaman watch, bukan playlistItems API v3
  if (/^RD[A-Za-z0-9_-]{11}$/.test(playlistId)) {
    const mix = await resolveYouTubeMix(playlistId, requester, maxTracks);
    if (mix && mix.length > 0) return mix;
  }

  const meta = await getYouTubePlaylistMeta(playlistId);
  const playlistTitle = meta?.title || "YouTube Playlist";
  const playlistUrl = `https://www.youtube.com/playlist?list=${playlistId}`;
  const playlistTotal = meta?.totalCount || 0;

  // 1. Cara utama: YouTube Data API v3 (butuh YOUTUBE_API_KEY)
  if (config.youtubeApiKey) {
    try {
      const base = `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails,snippet&playlistId=${encodeURIComponent(playlistId)}&maxResults=${maxTracks}&key=${encodeURIComponent(config.youtubeApiKey)}`;
      let urlToFetch = base;
      const allItems = [];
      let pageToken = "";
      // Ambil semua halaman (maks 500) supaya total lagu akurat, terutama untuk playlist Mix
      // yang nilai contentDetails.itemCount-nya sering salah.
      for (let page = 0; page < 5; page++) {
        const u = urlToFetch + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
        const res = await fetch(u, { signal: AbortSignal.timeout(10000) });
        if (!res.ok) {
          const txt = await res.text();
          console.warn(`YouTube API playlist HTTP ${res.status}:`, txt.slice(0, 200));
          break;
        }
        const json = await res.json();
        const items = json.items || [];
        allItems.push(...items);
        pageToken = json.nextPageToken || "";
        if (!pageToken) break;
        urlToFetch = base;
      }

      if (allItems.length > 0) {
        const limited = allItems.slice(0, maxTracks);
        const fallbackDetails = new Map(limited
          .filter((item) => item.contentDetails?.videoId)
          .map((item) => [item.contentDetails.videoId, {
            title: item.snippet?.title,
            seconds: 0,
            thumbnail: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || null
          }]));
        const details = await getYouTubeVideoDetails(limited.map((item) => item.contentDetails?.videoId), fallbackDetails);
        // Total = jumlah item asli dari pagination (lebih akurat daripada itemCount untuk Mix)
        const total = allItems.length || playlistTotal || limited.length;
        return limited.map((item, index) => {
          const videoId = item.contentDetails?.videoId;
          const metadata = details.get(videoId);
          const title = metadata?.title || item.snippet?.title || "YouTube Video";
          const duration = metadata?.seconds || 0;
          return {
            title,
            source: "youtube",
            url: `https://www.youtube.com/watch?v=${videoId}`,
            duration,
            durationFormatted: formatDuration(duration),
            thumbnail: metadata?.thumbnail || item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || null,
            requester,
            isPlaylist: true,
            playlistTitle,
            playlistUrl,
            playlistTotal: total,
            playlistAdded: limited.length,
            playlistIndex: index + 1
          };
        });
      }
    } catch (err) {
      console.warn("YouTube Data API playlist gagal:", err.message);
    }
  }

  // 2. Fallback: scrape HTML (bagian kecil video yang di-render)
  try {
    const res = await fetchYouTubePage(
      `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}&hl=en`,
      { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Accept-Language": "en-US,en", Cookie: "CONSENT=YES+; SOCS=CAI" }, signal: AbortSignal.timeout(10000) }
    );
    const html = await res.text();
    if (html.includes("We can't find that playlist") || html.includes("playlist does not exist")) return null;
    const ids = [...new Set([...html.matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g)].map((m) => m[1]))];
    const page = extractYouTubePlaylistPage(html);
    const pageVideos = page.videos.slice();
    const seenIds = new Set(pageVideos.map((video) => video.id));
    for (const videoId of ids) {
      if (!seenIds.has(videoId)) {
        pageVideos.push({ id: videoId, title: "", duration: 0, thumbnail: null });
        seenIds.add(videoId);
      }
    }
    if (pageVideos.length === 0) return null;

    const limited = pageVideos.slice(0, maxTracks);
    const fallbackDetails = new Map(limited.map((video) => [video.id, {
      title: video.title,
      seconds: video.duration,
      thumbnail: video.thumbnail
    }]));
    const details = await getYouTubeVideoDetails(limited.map((video) => video.id), fallbackDetails);
    const total = playlistTotal || pageVideos.length;
    const resolvedPlaylistTitle = page.title || playlistTitle;
    return limited.map((video, index) => {
      const metadata = details.get(video.id);
      const title = video.title && video.title !== "YouTube Video"
        ? video.title
        : metadata?.title || video.title || "YouTube Video";
      const duration = video.duration || metadata?.seconds || 0;
      return {
        title,
        source: "youtube",
        url: `https://www.youtube.com/watch?v=${video.id}`,
        duration,
        durationFormatted: formatDuration(duration),
        thumbnail: metadata?.thumbnail || video.thumbnail || `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
        requester,
        isPlaylist: true,
        playlistTitle: resolvedPlaylistTitle,
        playlistUrl,
        playlistTotal: total,
        playlistAdded: limited.length,
        playlistIndex: index + 1
      };
    });
  } catch (err) {
    console.warn("YouTube playlist scrape gagal:", err.message);
  }
  return null;
}

function isSpotifyInput(value = "") {
  const cleaned = stripWrappedUrl(value);
  if (/^spotify:(playlist|album|track|episode|show):[a-zA-Z0-9]+$/i.test(cleaned)) {
    return true;
  }
  try {
    return isSpotifyHost(new URL(cleaned).hostname);
  } catch {
    return false;
  }
}

function mapSpotifyApiTrack(t, requester, fallbackThumbnail = null, playlistMeta = null) {
  const title = t.name || "Spotify Track";
  const artist = (t.artists || []).map((a) => a.name).filter(Boolean).join(" & ") || "Unknown";
  const sec = Math.floor((t.duration_ms || 0) / 1000);
  const track = {
    title: `${artist} - ${title}`,
    trackName: title,
    query: `${artist} ${title} official audio`,
    artist,
    artistId: (t.artists || [])[0]?.uri?.replace(/^spotify:artist:/, "") || null,
    source: "spotify",
    url: `https://open.spotify.com/track/${t.id}`,
    duration: sec,
    durationFormatted: formatDuration(sec),
    thumbnail: (t.album?.images || [])[0]?.url || fallbackThumbnail || null,
    requester
  };
  if (playlistMeta) {
    track.isPlaylist = true;
    track.playlistTitle = playlistMeta.title;
    track.playlistUrl = playlistMeta.url;
    track.playlistIndex = playlistMeta.index;
    track.playlistTotal = playlistMeta.total;
    track.playlistAdded = playlistMeta.added;
  }
  return track;
}

/**
 * Resolves Spotify link (track/album/playlist/short link/URI) via Spotify Web API,
 * public embed playlist/album metadata, and oEmbed fallback.
 */
async function resolveSpotify(url, requester, { fetchImpl = fetch, getToken = getSpotifyAccessToken } = {}) {
  const resolvedUrl = await resolveSpotifyShortUrl(url, fetchImpl);
  const target = parseSpotifyTarget(resolvedUrl);
  const canonicalUrl = target?.canonicalUrl || resolvedUrl;

  if (config.spotifyClientId && config.spotifyClientSecret && target) {
    try {
      const token = await getToken();
      const { type, id } = target;

      if (type === "playlist" && id) {
        const plRes = await fetchImpl(`https://api.spotify.com/v1/playlists/${id}?limit=100`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8000)
        });
        if (!plRes.ok) {
          console.warn(`Spotify playlist HTTP ${plRes.status}`);
          throw new Error(`Spotify playlist HTTP ${plRes.status}`);
        }
        const pl = await plRes.json();
        const collection = pl.tracks || pl.items || {};
        const rawItems = [...(collection.items || [])];
        let nextUrl = collection.next || null;
        while (nextUrl && rawItems.filter((i) => (i?.track || i?.item)?.id).length < 100) {
          const nextRes = await fetchImpl(nextUrl, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(8000)
          });
          if (!nextRes.ok) break;
          const nextPage = await nextRes.json();
          rawItems.push(...(nextPage.items || []));
          nextUrl = nextPage.next || null;
        }

        const playlistTitle = pl.name || "Spotify Playlist";
        const coverThumbnail = (pl.images || [])[0]?.url || null;
        const playable = rawItems
          .map((item) => item?.track || item?.item)
          .filter((t) => t?.id && t.is_playable !== false)
          .slice(0, 100);
        const total = Number(collection.total) || playable.length;
        const out = playable.map((t, index) => mapSpotifyApiTrack(t, requester, coverThumbnail, {
          title: playlistTitle,
          url: canonicalUrl,
          index: index + 1,
          total,
          added: playable.length
        }));
        if (out.length > 0) return out;
      }

      if (type === "album" && id) {
        const alRes = await fetchImpl(`https://api.spotify.com/v1/albums/${id}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8000)
        });
        if (!alRes.ok) {
          console.warn(`Spotify album HTTP ${alRes.status}`);
          throw new Error(`Spotify album HTTP ${alRes.status}`);
        }
        const al = await alRes.json();
        const albumTitle = al.name || "Spotify Album";
        const coverThumbnail = (al.images || [])[0]?.url || null;
        const playable = (al.tracks?.items || []).filter((t) => t?.id).slice(0, 100);
        const total = Number(al.tracks?.total) || playable.length;
        const out = playable.map((t, index) => mapSpotifyApiTrack(t, requester, coverThumbnail, {
          title: albumTitle,
          url: canonicalUrl,
          index: index + 1,
          total,
          added: playable.length
        }));
        if (out.length > 0) return out;
      }

      if (type === "track" && id) {
        const trRes = await fetchImpl(`https://api.spotify.com/v1/tracks/${id}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8000)
        });
        if (!trRes.ok) {
          console.warn(`Spotify track HTTP ${trRes.status}`);
          throw new Error(`Spotify track HTTP ${trRes.status}`);
        }
        const tr = await trRes.json();
        return [mapSpotifyApiTrack(tr, requester)];
      }
    } catch (err) {
      console.warn("Spotify Web API gagal, coba embed/oEmbed:", err.message);
    }
  }

  if (target && ["playlist", "album"].includes(target.type)) {
    try {
      const tracks = await getSpotifyEmbedCollectionTracks(canonicalUrl, requester, fetchImpl);
      if (tracks.length > 0) return tracks;
    } catch (error) {
      console.warn("Spotify embed collection metadata gagal:", error.message);
    }
    return null;
  }

  // Fallback: oEmbed (hanya track, tanpa credentials juga bisa)
  try {
    const oembedRes = await fetchImpl(`https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalUrl)}`, {
      signal: AbortSignal.timeout(5000)
    });
    if (oembedRes.ok) {
      const data = await oembedRes.json();
      const rawTitle = data.title || "Spotify Track";
      let spotifyMetadata = null;
      try {
        spotifyMetadata = await getSpotifyEmbedMetadata(canonicalUrl, fetchImpl);
      } catch (error) {
        console.warn("Spotify embed metadata gagal:", error.message);
      }
      const trackName = spotifyMetadata?.name || rawTitle;
      const artist = spotifyMetadata?.artists.join(" & ") || "";
      const sec = Math.floor((spotifyMetadata?.duration || 0) / 1000);
      const title = artist ? `${artist} - ${trackName}` : trackName;
      const thumbnail = data.thumbnail_url || null;
      return [{
        title,
        trackName,
        query: `${artist ? `${artist} ` : ""}${trackName} official audio`,
        artist,
        source: "spotify",
        url: canonicalUrl,
        duration: sec,
        durationFormatted: formatDuration(sec),
        thumbnail,
        requester
      }];
    }
  } catch (err) {
    console.warn("Spotify oEmbed gagal:", err.message);
  }
  return null;
}


/**
 * Resolves Deezer link (track/album)
 */
async function resolveDeezer(url, requester) {
  const match = url.match(/deezer\.com\/(?:\w{2}\/)?(track|album)\/(\d+)/i);
  if (!match) return null;
  const type = match[1].toLowerCase();
  const id = match[2];

  try {
    const res = await fetch(`https://api.deezer.com/${type}/${id}`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();

    if (type === "track") {
      const title = `${data.artist?.name} - ${data.title}`;
      const sec = data.duration || 0;
      return [{
        title,
        query: `${title} official audio`,
        artist: data.artist?.name || "",
        artistId: data.artist?.id || null,
        source: "deezer",
        url: data.link || url,
        duration: sec,
        durationFormatted: formatDuration(sec),
        thumbnail: data.album?.cover_big || data.album?.cover || null,
        requester
      }];
    } else if (type === "album" && data.tracks?.data) {
      return data.tracks.data.slice(0, 50).map((t) => {
        const title = `${t.artist?.name || data.artist?.name} - ${t.title}`;
        const sec = t.duration || 0;
        return {
          title,
          query: `${title} official audio`,
          artist: t.artist?.name || data.artist?.name || "",
          artistId: t.artist?.id || data.artist?.id || null,
          source: "deezer",
          url: t.link,
          duration: sec,
          durationFormatted: formatDuration(sec),
          thumbnail: data.cover_big || data.cover || null,
          requester
        };
      });
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Mencari lirik lagu lengkap menggunakan lrclib.net (bebas kuota, akurat & instan)
 */
async function fetchLyrics(trackTitle, artistName = "") {
  try {
    let clean = trackTitle
      .replace(/[\(\[\{].*?[\)\]\}]/g, "")
      .replace(/ft\..*|feat\..*/i, "")
      .trim();

    if (artistName) {
      const url = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(artistName)}&track_name=${encodeURIComponent(clean)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const json = await res.json();
        if (json.plainLyrics) return { lyrics: json.plainLyrics, title: json.trackName, artist: json.artistName };
      }
    }

    const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(clean)}`;
    const searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(4000) });
    if (searchRes.ok) {
      const list = await searchRes.json();
      if (Array.isArray(list) && list.length > 0) {
        const item = list.find((i) => i.plainLyrics) || list[0];
        if (item?.plainLyrics) {
          return { lyrics: item.plainLyrics, title: item.trackName, artist: item.artistName };
        }
      }
    }
  } catch (err) {
    console.warn("fetchLyrics error:", err.message);
  }
  return null;
}

/**
 * Fitur pencarian lagu cepat & ringan (anti-lag, batasi hasil & waktu respon)
 */
async function searchTracks(query, requester = null) {
  try {
    const searchResults = await ytSearch(query.trim());
    if (!searchResults || !searchResults.videos || searchResults.videos.length === 0) {
      return [];
    }
    return searchResults.videos.slice(0, 10).map((video) => {
      const sec = video.seconds || 0;
      return {
        title: video.title,
        source: "youtube",
        url: video.url,
        duration: sec,
        durationFormatted: video.timestamp || formatDuration(sec),
        thumbnail: video.thumbnail || video.image || null,
        requester
      };
    });
  } catch (err) {
    console.warn("searchTracks error:", err.message);
    return [];
  }
}

/**
 * Resolve query/URL into track objects
 */
async function resolveTracks(query, allowedHosts = [], requester = null) {
  const trimmed = stripWrappedUrl(query);

  // Playlist diprioritaskan agar link video yang menyertakan list= memasukkan antrean playlist.
  if (extractYouTubePlaylistId(trimmed)) {
    const ytPl = await resolveYouTubePlaylist(trimmed, requester);
    if (ytPl && ytPl.length > 0) return ytPl;
    throw new Error("Tidak dapat memuat playlist YouTube. Pastikan playlist bisa diakses publik.");
  }

  // 1. Cek YouTube URL (watch, youtu.be, shorts)
  const ytVideoId = extractYouTubeId(trimmed);
  if (ytVideoId) {
    try {
      const videoInfo = await getYouTubeVideoInfo(ytVideoId);
      if (videoInfo && videoInfo.title) {
        const sec = videoInfo.seconds || 0;
        return [{
          title: videoInfo.title,
          source: "youtube",
          url: `https://www.youtube.com/watch?v=${ytVideoId}`,
          duration: sec,
          durationFormatted: videoInfo.timestamp || formatDuration(sec),
          thumbnail: videoInfo.thumbnail || videoInfo.image || `https://i.ytimg.com/vi/${ytVideoId}/hqdefault.jpg`,
          requester
        }];
      }
    } catch (e) {
      console.warn("Resolving yt videoId error:", e.message);
    }
    return [{
      title: "YouTube Audio",
      source: "youtube",
      url: `https://www.youtube.com/watch?v=${ytVideoId}`,
      duration: 0,
      durationFormatted: "00:00",
      thumbnail: `https://i.ytimg.com/vi/${ytVideoId}/hqdefault.jpg`,
      requester
    }];
  }

  // 2. Cek Spotify link (playlist/album/track, short link spotify.link/spoti.fi, atau URI spotify:...)
  if (isSpotifyInput(trimmed)) {
    const spResult = await resolveSpotify(trimmed, requester);
    if (spResult && spResult.length > 0) return spResult;
    throw new Error(
      "Tidak dapat memuat playlist/track Spotify ini. Pastikan link valid dan playlist bersifat publik."
    );
  }

  // 3. Cek Deezer link
  if (trimmed.includes("deezer.com")) {
    const dzResult = await resolveDeezer(trimmed, requester);
    if (dzResult && dzResult.length > 0) return dzResult;
  }

  // 4. Cek SoundCloud URL
  if (isSoundCloudUrl(trimmed)) {
    try {
      const soundCloudTracks = await getSoundCloudAdapter().resolve(trimmed, requester);
      return Array.isArray(soundCloudTracks) ? soundCloudTracks : [soundCloudTracks];
    } catch (err) {
      console.warn("SoundCloud resolving error:", err.message);
      throw new Error(`Tidak dapat memuat lagu SoundCloud: ${err.message}`);
    }
  }

  // 5. Direct audio URL
  if (/^https?:\/\//i.test(trimmed)) {
    let validUrl = trimmed;
    if (allowedHosts.length > 0) {
      try {
        validUrl = validateAudioUrl(trimmed, allowedHosts).toString();
      } catch {
        // abaikan
      }
    }
    if (validUrl === trimmed) {
      const parsed = new URL(trimmed);
      const filename = parsed.pathname.split("/").filter(Boolean).pop() || parsed.hostname;
      return [{
        title: decodeURIComponent(filename).slice(0, 200),
        source: "direct",
        url: trimmed,
        duration: 0,
        durationFormatted: "Live Stream",
        thumbnail: null,
        requester
      }];
    }
  }

  // 6. Pencarian default berupa kata kunci/judul lagu via Deezer Metadata (cepat):
  const deezerInfo = await searchDeezer(trimmed);
  if (deezerInfo) {
    const title = `${deezerInfo.artist?.name} - ${deezerInfo.title}`;
    const sec = deezerInfo.duration || 0;
    return [{
      title,
      query: `${title} official audio`,
      artist: deezerInfo.artist?.name || "",
      artistId: deezerInfo.artist?.id || null,
      source: "deezer_search",
      url: deezerInfo.link || `https://www.deezer.com/track/${deezerInfo.id}`,
      duration: sec,
      durationFormatted: formatDuration(sec),
      thumbnail: deezerInfo.album?.cover_big || deezerInfo.album?.cover || null,
      requester
    }];
  }

  // Fallback YouTube Search
  const searchResults = await ytSearch(trimmed);
  if (searchResults && searchResults.videos && searchResults.videos.length > 0) {
    const video = searchResults.videos[0];
    const sec = video.seconds || 0;
    return [{
      title: video.title || trimmed,
      source: "youtube",
      url: video.url,
      duration: sec,
      durationFormatted: video.timestamp || formatDuration(sec),
      thumbnail: video.thumbnail || video.image || null,
      requester
    }];
  }

  throw new Error(`Tidak dapat menemukan lagu untuk: "${query}".`);
}

/**
 * Rekomendasi memakai radio artis jika metadata artis tersedia, lalu video YouTube terkait.
 */
async function getAutoplayRecommendation(lastTrack, playedUrls = new Set(), {
  searchArtist = searchDeezer,
  getRelated = (url) => ytdl.getRelated(url)
} = {}) {
  if (!lastTrack || !lastTrack.title) return null;

  // Jangan menebak artis dari judul video; itu sering menghasilkan radio yang tidak terkait.
  try {
    let artistId = lastTrack.artistId;
    if (!artistId && lastTrack.artist) {
      const dzSearch = await searchArtist(lastTrack.artist);
      artistId = dzSearch?.artist?.id;
    }

    if (artistId) {
      const radioRes = await fetch(`https://api.deezer.com/artist/${artistId}/radio?limit=25`, {
        signal: AbortSignal.timeout(3500)
      });

      if (radioRes.ok) {
        const radioJson = await radioRes.json();
        const candidateTracks = radioJson.data || [];
        const shuffled = [...candidateTracks];
        for (let index = shuffled.length - 1; index > 0; index -= 1) {
          const randomIndex = Math.floor(Math.random() * (index + 1));
          [shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]];
        }

        for (const t of shuffled) {
          const fullTitle = `${t.artist?.name} - ${t.title}`;
          const lower = fullTitle.toLowerCase();
          const cleanLast = lastTrack.title.toLowerCase().replace(/[\(\[\{].*?[\)\]\}]/g, "").trim();

          if (
            playedUrls.has(lower) ||
            playedUrls.has(t.link || "") ||
            lower.includes(cleanLast) ||
            cleanLast.includes(t.title.toLowerCase()) ||
            t.duration < 30 ||
            t.duration > 720
          ) {
            continue;
          }

          const sec = t.duration || 0;
          return {
            title: fullTitle,
            query: `${fullTitle} official audio`,
            artist: t.artist?.name || "",
            artistId: t.artist?.id || null,
            source: "deezer_search",
            url: t.link || `https://www.deezer.com/track/${t.id}`,
            duration: sec,
            durationFormatted: formatDuration(sec),
            thumbnail: t.album?.cover_big || t.album?.cover || null,
            requester: "Autoplay 📻"
          };
        }
      }
    }
  } catch (err) {
    console.warn("Deezer Autoplay error:", err.message);
  }

  // YouTube recommendations are more relevant than guessing an artist from a video title.
  if (lastTrack.actualYtUrl || (lastTrack.url && (lastTrack.url.includes("youtube") || lastTrack.url.includes("youtu.be")))) {
    try {
      const targetUrl = lastTrack.actualYtUrl || lastTrack.url;
      const related = await getRelated(targetUrl);
      if (Array.isArray(related) && related.length > 0) {
        const valid = related.filter((v) => {
          if (!v || !v.title || !v.url) return false;
          const lower = v.title.toLowerCase();
          return !playedUrls.has(v.url) && !playedUrls.has(lower) && v.lengthSeconds > 30 && v.lengthSeconds <= 720;
        });

        if (valid.length > 0) {
          const chosen = valid[Math.floor(Math.random() * Math.min(valid.length, 5))];
          const sec = chosen.lengthSeconds || 0;
          return {
            title: chosen.title,
            source: "youtube",
            url: chosen.url,
            duration: sec,
            durationFormatted: formatDuration(sec),
            thumbnail: chosen.thumbnails?.[1]?.url || chosen.thumbnails?.[0]?.url || null,
            requester: "Autoplay 📻"
          };
        }
      }
    } catch {
      // ignore
    }
  }

  return null;
}

const MAX_YT_MATCH_CACHE = 200;
const YT_MATCH_CACHE_TTL_MS = 60 * 60 * 1000;
const YTDL_STREAM_HIGH_WATER_MARK = 1 << 19; // 512 KiB buffer (~32s audio at 128kbps)
const ytMatchCache = new Map();

function getCachedYouTubeMatch(cacheKey) {
  const cached = ytMatchCache.get(cacheKey);
  if (!cached) return null;
  if (Date.now() > cached.expiresAt) {
    ytMatchCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU insertion order
  ytMatchCache.delete(cacheKey);
  ytMatchCache.set(cacheKey, cached);
  return cached.video;
}

function setCachedYouTubeMatch(cacheKey, video) {
  if (!cacheKey || !video?.url) return;
  if (ytMatchCache.has(cacheKey)) ytMatchCache.delete(cacheKey);
  while (ytMatchCache.size >= MAX_YT_MATCH_CACHE) {
    const oldestKey = ytMatchCache.keys().next().value;
    ytMatchCache.delete(oldestKey);
  }
  ytMatchCache.set(cacheKey, {
    video: {
      url: video.url,
      thumbnail: video.thumbnail || video.image || null,
      seconds: video.seconds || 0,
      timestamp: video.timestamp || formatDuration(video.seconds || 0)
    },
    expiresAt: Date.now() + YT_MATCH_CACHE_TTL_MS
  });
}

function applyMatchedYouTubeMetadata(track, ytVideo) {
  track.actualYtUrl = ytVideo.url;
  if (!track.thumbnail) track.thumbnail = ytVideo.thumbnail || ytVideo.image || null;
  if (!track.duration || track.duration === 0) {
    track.duration = ytVideo.seconds || 0;
    track.durationFormatted = ytVideo.timestamp || formatDuration(ytVideo.seconds);
  }
}

async function resolveMatchedYouTubeTrack(track, {
  findSpotify = findSpotifyYouTubeMatch,
  searchYt = ytSearch
} = {}) {
  if (!track || !["spotify", "deezer", "deezer_search"].includes(track.source) || !track.query) {
    return null;
  }
  if (track.actualYtUrl) return track.actualYtUrl;

  const cacheKey = `${track.source}:${track.url || track.query}`;
  const cached = getCachedYouTubeMatch(cacheKey);
  if (cached) {
    applyMatchedYouTubeMetadata(track, cached);
    return track.actualYtUrl;
  }

  let ytVideo;
  if (track.source === "spotify") {
    ytVideo = await findSpotify(track);
  } else {
    const searchResults = await searchYt(track.query);
    ytVideo = searchResults?.videos?.[0] || null;
  }
  if (!ytVideo) {
    throw new Error(`Tidak dapat menemukan stream audio yang cocok untuk "${track.title}".`);
  }

  applyMatchedYouTubeMetadata(track, ytVideo);
  setCachedYouTubeMatch(cacheKey, ytVideo);
  return track.actualYtUrl;
}

async function preResolveTrack(track, deps) {
  if (!track || track.actualYtUrl) return track?.actualYtUrl || null;
  if (!["spotify", "deezer", "deezer_search"].includes(track.source) || !track.query) {
    return null;
  }
  if (!track._preResolvePromise) {
    track._preResolvePromise = resolveMatchedYouTubeTrack(track, deps).finally(() => {
      delete track._preResolvePromise;
    });
  }
  return track._preResolvePromise;
}

/**
 * Membuka readable audio stream
 */
async function openAudioStream(track, allowedHosts = []) {
  if ((track.source === "spotify" || track.source === "deezer" || track.source === "deezer_search") && track.query) {
    const targetUrl = track._preResolvePromise
      ? await track._preResolvePromise
      : await resolveMatchedYouTubeTrack(track);
    const stream = await ytdl.download(targetUrl, {
      filter: { hasAudio: true, hasVideo: false },
      quality: "highestaudio",
      highWaterMark: YTDL_STREAM_HIGH_WATER_MARK
    });
    return { stream, type: "arbitrary" };
  }

  if (track.source === "youtube") {
    track.actualYtUrl = track.url;
    const stream = await ytdl.download(track.url, {
      filter: { hasAudio: true, hasVideo: false },
      quality: "highestaudio",
      highWaterMark: YTDL_STREAM_HIGH_WATER_MARK
    });
    return { stream, type: "arbitrary" };
  }

  if (track.source === "soundcloud") {
    return getSoundCloudAdapter().stream(track.soundCloudInfo || track.url);
  }

  let url = track.url;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("Audio source request timed out.")), 15_000);
    let response;
    try {
      response = await fetch(url, {
        redirect: "manual",
        headers: { Accept: "audio/*, application/octet-stream;q=0.9" },
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || redirects === MAX_REDIRECTS) {
        throw new Error("Sumber audio memiliki terlalu banyak redirect.");
      }
      url = new URL(location, url).toString();
      continue;
    }

    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Sumber audio HTTP ${response.status}.`);
    }

    return {
      stream: Readable.fromWeb(response.body),
      type: "arbitrary"
    };
  }

  throw new Error("Tidak dapat membuka stream audio.");
}

module.exports = {
  openAudioStream,
  preResolveTrack,
  resolveMatchedYouTubeTrack,
  YTDL_STREAM_HIGH_WATER_MARK,
  resolveTracks,
  formatDuration,
  getAutoplayRecommendation,
  fetchLyrics,
  searchTracks,
  getSpotifyAccessToken,
  parseSpotifyTarget,
  isSpotifyInput,
  resolveSpotifyShortUrl,
  extractSpotifyEmbedCollectionTracks,
  getSpotifyEmbedCollectionTracks,
  extractSpotifyEmbedMetadata,
  getSpotifyEmbedMetadata,
  getSpotifyYouTubeMatch,
  getSpotifyYouTubeSearchQueries,
  findSpotifyYouTubeMatch,
  installYouTubeHeaderLimit,
  fetchYouTubePage,
  resolveSpotify,
  resolveYouTubePlaylist,
  extractYouTubePlaylistId,
  createSoundCloudAdapter
};
