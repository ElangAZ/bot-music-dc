require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DISCORD_TOKEN ||= "test-discord-token";
const {
  YTDL_STREAM_HIGH_WATER_MARK,
  extractSpotifyEmbedCollectionTracks,
  extractSpotifyEmbedMetadata,
  findSpotifyYouTubeMatch,
  getSpotifyYouTubeMatch,
  isSpotifyInput,
  parseSpotifyTarget,
  preResolveTrack,
  resolveMatchedYouTubeTrack,
  resolveSpotify
} = require("../src/audio-source");

test("resolves Spotify embed playlist entries in order when API track access is unavailable", () => {
  const url = "https://open.spotify.com/playlist/playlistid?si=test";
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: "playlist",
              name: "14",
              id: "playlistid",
              trackList: [
                {
                  entityType: "track",
                  uri: "spotify:track:trackone",
                  title: "Love Shine",
                  subtitle: "LEEHEESANG",
                  duration: 266499,
                  isPlayable: true
                },
                {
                  entityType: "track",
                  uri: "spotify:track:tracktwo",
                  title: "Unavailable song",
                  subtitle: "Artist",
                  duration: 100000,
                  isPlayable: false
                },
                {
                  entityType: "track",
                  uri: "spotify:track:trackthree",
                  title: "EVERYTHING",
                  subtitle: "The Black Skirts",
                  duration: 293000,
                  isPlayable: true
                }
              ]
            }
          }
        }
      }
    }
  })}</script>`;

  const tracks = extractSpotifyEmbedCollectionTracks(html, url, "requester");
  assert.deepEqual(tracks.map((track) => track.title), [
    "LEEHEESANG - Love Shine",
    "The Black Skirts - EVERYTHING"
  ]);
  assert.deepEqual(tracks.map((track) => track.url), [
    "https://open.spotify.com/track/trackone",
    "https://open.spotify.com/track/trackthree"
  ]);
  assert.equal(tracks[0].query, "LEEHEESANG Love Shine official audio");
  assert.equal(tracks[0].playlistTitle, "14");
  assert.equal(tracks[0].playlistUrl, "https://open.spotify.com/playlist/playlistid");
  assert.equal(tracks[0].playlistIndex, 1);
  assert.equal(tracks[1].playlistIndex, 2);
  assert.equal(tracks[0].playlistTotal, 3);
  assert.equal(tracks[0].playlistAdded, 2);
  assert.equal(tracks[1].requester, "requester");
});

test("reads exact artist, title, and duration from Spotify embed metadata", () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: "track",
              name: "okay.",
              artists: [{ name: "Tenxi" }],
              duration: 119248
            }
          }
        }
      }
    }
  })}</script>`;

  assert.deepEqual(extractSpotifyEmbedMetadata(html), {
    name: "okay.",
    artists: ["Tenxi"],
    duration: 119248
  });
});

test("chooses the YouTube result matching Spotify title, artist, and duration", () => {
  const wrongResult = {
    title: "Midnight City (Cover)",
    author: { name: "Random Cover Channel" },
    seconds: 244,
    url: "https://youtube.com/watch?v=wrong"
  };
  const matchingResult = {
    title: "M83 - Midnight City (Official Audio)",
    author: { name: "M83" },
    seconds: 245,
    url: "https://youtube.com/watch?v=matching"
  };

  assert.equal(
    getSpotifyYouTubeMatch([wrongResult, matchingResult], {
      title: "M83 - Midnight City",
      trackName: "Midnight City",
      artist: "M83",
      duration: 244
    }),
    matchingResult
  );
});

test("rejects a YouTube result that does not match the Spotify track", () => {
  assert.equal(
    getSpotifyYouTubeMatch([{
      title: "Midnight City (Live Cover)",
      author: { name: "Unknown Artist" },
      seconds: 600
    }], {
      title: "M83 - Midnight City",
      trackName: "Midnight City",
      artist: "M83",
      duration: 244
    }),
    null
  );
});

test("handles accented titles and omits duration scoring when metadata is missing", () => {
  const matchingResult = {
    title: "Beyoncé - Déjà Vu",
    author: { name: "Beyoncé" },
    seconds: 0
  };

  assert.equal(
    getSpotifyYouTubeMatch([matchingResult], {
      title: "Beyoncé - Déjà Vu",
      trackName: "Déjà Vu",
      artist: "Beyoncé",
      duration: 215
    }),
    matchingResult
  );
});

test("retries Spotify searches with normalized artist separators when the first query has no match", async () => {
  const track = {
    title: "Rizky Febian, Ziva Magnolya - Terlukis Indah",
    trackName: "Terlukis Indah",
    artist: "Rizky Febian,\u00a0Ziva Magnolya",
    query: "Rizky Febian,\u00a0Ziva Magnolya Terlukis Indah official audio",
    duration: 227
  };
  const queries = [];
  const match = await findSpotifyYouTubeMatch(track, async (query) => {
    queries.push(query);
    if (queries.length === 1) return { videos: [] };
    return {
      videos: [{
        title: "Rizky Febian & Ziva Magnolya - Terlukis Indah (Official Music Video)",
        author: { name: "Rizky Febian" },
        seconds: 228,
        url: "https://youtube.com/watch?v=matching"
      }]
    };
  });

  assert.equal(queries.length, 2);
  assert.equal(queries[1], "Rizky Febian Ziva Magnolya Terlukis Indah official audio");
  assert.equal(match.url, "https://youtube.com/watch?v=matching");
});

test("parses Spotify URIs, user playlist URLs, embed URLs, and short links", () => {
  assert.deepEqual(parseSpotifyTarget("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M"), {
    type: "playlist",
    id: "37i9dQZF1DXcBWIGoYBM5M",
    canonicalUrl: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
  });
  assert.deepEqual(
    parseSpotifyTarget("<https://open.spotify.com/user/spotify/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc>"),
    {
      type: "playlist",
      id: "37i9dQZF1DXcBWIGoYBM5M",
      canonicalUrl: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
    }
  );
  assert.deepEqual(parseSpotifyTarget("https://open.spotify.com/embed/playlist/abc123"), {
    type: "playlist",
    id: "abc123",
    canonicalUrl: "https://open.spotify.com/playlist/abc123"
  });
  assert.equal(isSpotifyInput("https://spotify.link/abc123"), true);
  assert.equal(isSpotifyInput("https://spoti.fi/abc123"), true);
  assert.equal(isSpotifyInput("spotify:playlist:abc123"), true);
  assert.equal(isSpotifyInput("search spotify playlist vibes"), false);
});

test("extracts playlist cover art and cleans NBSP artist separators from embed data", () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: "playlist",
              name: "Chill Mix",
              id: "chill123",
              coverArt: {
                sources: [{ url: "https://image-cdn.spotifycdn.com/cover.jpg" }]
              },
              trackList: [
                {
                  entityType: "track",
                  uri: "spotify:track:t1",
                  title: "Moments",
                  subtitle: "Klemsis,\u00a0Aboueb",
                  duration: 120000,
                  isPlayable: true
                }
              ]
            }
          }
        }
      }
    }
  })}</script>`;

  const tracks = extractSpotifyEmbedCollectionTracks(html, "https://open.spotify.com/playlist/chill123", "tester");
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].artist, "Klemsis, Aboueb");
  assert.equal(tracks[0].title, "Klemsis, Aboueb - Moments");
  assert.equal(tracks[0].thumbnail, "https://image-cdn.spotifycdn.com/cover.jpg");
});

test("resolves spotify.link short links and Spotify URIs via embed playlist fallback", async () => {
  const embedHtml = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: "playlist",
              name: "Short Link Playlist",
              id: "pl123",
              trackList: [
                {
                  entityType: "track",
                  uri: "spotify:track:tr1",
                  title: "Song One",
                  subtitle: "Artist A",
                  duration: 180000,
                  isPlayable: true
                }
              ]
            }
          }
        }
      }
    }
  })}</script>`;

  const seenUrls = [];
  const fakeFetch = async (url) => {
    seenUrls.push(String(url));
    if (String(url).startsWith("https://spotify.link/")) {
      return {
        ok: true,
        url: "https://open.spotify.com/playlist/pl123?si=xyz",
        body: { cancel: async () => {} }
      };
    }
    if (String(url).startsWith("https://api.spotify.com/")) {
      return { ok: false, status: 403, text: async () => "Forbidden" };
    }
    if (String(url) === "https://open.spotify.com/embed/playlist/pl123") {
      return { ok: true, text: async () => embedHtml };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const fromShort = await resolveSpotify("https://spotify.link/demo", "tester", {
    fetchImpl: fakeFetch,
    getToken: async () => "fake-token"
  });
  assert.equal(fromShort.length, 1);
  assert.equal(fromShort[0].playlistTitle, "Short Link Playlist");
  assert.equal(fromShort[0].isPlaylist, true);

  const fromUri = await resolveSpotify("spotify:playlist:pl123", "tester", {
    fetchImpl: fakeFetch,
    getToken: async () => "fake-token"
  });
  assert.equal(fromUri.length, 1);
  assert.equal(fromUri[0].title, "Artist A - Song One");
  assert.ok(seenUrls.includes("https://open.spotify.com/embed/playlist/pl123"));
});

test("continues searching alternate queries when a Spotify YouTube search attempt fails", async () => {
  const track = {
    title: "Artist - Song",
    trackName: "Song",
    artist: "Artist",
    query: "Artist Song official audio",
    duration: 200
  };
  let calls = 0;
  const match = await findSpotifyYouTubeMatch(track, async () => {
    calls += 1;
    if (calls === 1) throw "http status: 302";
    return {
      videos: [{
        title: "Artist - Song (Official Audio)",
        author: { name: "Artist" },
        seconds: 200,
        url: "https://youtube.com/watch?v=ok"
      }]
    };
  });

  assert.equal(calls, 2);
  assert.equal(match?.url, "https://youtube.com/watch?v=ok");
});

test("caches matched YouTube URLs across pre-resolve and repeated track playback", async () => {
  assert.equal(YTDL_STREAM_HIGH_WATER_MARK, 1 << 19);

  let lookUps = 0;
  const fakeFinder = async () => {
    lookUps += 1;
    return {
      url: "https://youtube.com/watch?v=cached123",
      thumbnail: "https://i.ytimg.com/vi/cached123/hqdefault.jpg",
      seconds: 205,
      timestamp: "03:25"
    };
  };

  const track1 = {
    title: "Cache Artist - Cache Song",
    source: "spotify",
    url: "https://open.spotify.com/track/cachetest1",
    query: "Cache Artist Cache Song official audio",
    duration: 0
  };
  const track2 = { ...track1 };

  const url1 = await preResolveTrack(track1, { findSpotify: fakeFinder });
  const url2 = await resolveMatchedYouTubeTrack(track2, { findSpotify: fakeFinder });
  const url1Again = await resolveMatchedYouTubeTrack(track1, { findSpotify: fakeFinder });

  assert.equal(lookUps, 1);
  assert.equal(url1, "https://youtube.com/watch?v=cached123");
  assert.equal(url2, "https://youtube.com/watch?v=cached123");
  assert.equal(url1Again, "https://youtube.com/watch?v=cached123");
  assert.equal(track2.durationFormatted, "03:25");
});
