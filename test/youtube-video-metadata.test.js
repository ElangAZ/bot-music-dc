const test = require("node:test");
const assert = require("node:assert/strict");

const originalDiscordToken = process.env.DISCORD_TOKEN;
const originalYoutubeApiKey = process.env.YOUTUBE_API_KEY;
const originalFetch = global.fetch;
process.env.DISCORD_TOKEN ||= "test-discord-token";
process.env.YOUTUBE_API_KEY = "test-youtube-api-key";

const {
  extractYouTubePlaylistId,
  resolveTracks,
  resolveYouTubePlaylist
} = require("../src/audio-source");

test("extracts playlist IDs from YouTube Music and YouTube playlist URL formats", () => {
  assert.equal(
    extractYouTubePlaylistId("https://music.youtube.com/playlist?list=PLHTYw29YMtzY&si=test"),
    "PLHTYw29YMtzY"
  );
  assert.equal(
    extractYouTubePlaylistId("https://music.youtube.com/watch?v=abcdefghijk&list=RDCLAK5uy_test"),
    "RDCLAK5uy_test"
  );
  assert.equal(
    extractYouTubePlaylistId("https://www.youtube.com/playlist?list=PLabcdefghijk"),
    "PLabcdefghijk"
  );
  assert.equal(
    extractYouTubePlaylistId("https://youtube.com.example.org/playlist?list=PLabcdefghijk"),
    null
  );
});

test("resolves YouTube URL metadata through the Data API", async () => {
  const videoId = "abcdefghijk";
  global.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.hostname, "www.googleapis.com");
    assert.equal(url.pathname, "/youtube/v3/videos");
    assert.equal(url.searchParams.get("id"), videoId);
    return {
      ok: true,
      json: async () => ({
        items: [{
          snippet: {
            title: "Test song",
            thumbnails: { high: { url: "https://example.com/thumbnail.jpg" } }
          },
          contentDetails: { duration: "PT1H2M3S" }
        }]
      })
    };
  };

  try {
    const [track] = await resolveTracks(`https://youtu.be/${videoId}`);
    assert.equal(track.title, "Test song");
    assert.equal(track.duration, 3723);
    assert.equal(track.durationFormatted, "01:02:03");
    assert.equal(track.thumbnail, "https://example.com/thumbnail.jpg");
  } finally {
    global.fetch = originalFetch;
    if (originalDiscordToken === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = originalDiscordToken;
    if (originalYoutubeApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalYoutubeApiKey;
  }
});

test("resolves playlist titles and durations from YouTube page metadata", async () => {
  const videoId = "abcdefghijk";
  const pageData = {
    metadata: {
      playlistMetadataRenderer: { title: "Playlist title from YouTube" }
    },
    contents: [{
      playlistVideoRenderer: {
        videoId,
        title: { runs: [{ text: "Actual song title" }] },
        lengthText: { simpleText: "4:21" },
        thumbnail: { thumbnails: [{ url: "https://example.com/playlist-thumbnail.jpg" }] }
      }
    }]
  };
  const html = `<script>var ytInitialData = ${JSON.stringify(pageData)};</script>`;
  global.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/youtube/v3/playlists" || url.pathname === "/youtube/v3/playlistItems") {
      return { ok: false, status: 403, text: async () => "API unavailable" };
    }
    if (url.hostname === "www.youtube.com" && url.pathname === "/playlist") {
      return { ok: true, text: async () => html };
    }
    if (url.pathname === "/youtube/v3/videos") {
      return { ok: false, status: 403, text: async () => "API unavailable" };
    }
    throw new Error(`Unexpected request: ${url.href}`);
  };

  try {
    const [track] = await resolveYouTubePlaylist(
      "https://www.youtube.com/playlist?list=PLabcdefghijk",
      "requester"
    );
    assert.equal(track.title, "Actual song title");
    assert.equal(track.duration, 261);
    assert.equal(track.durationFormatted, "04:21");
    assert.equal(track.thumbnail, "https://example.com/playlist-thumbnail.jpg");
    assert.equal(track.playlistTitle, "Playlist title from YouTube");
  } finally {
    global.fetch = originalFetch;
  }
});

test("resolves YouTube Music playlist links through the normal play resolver", async () => {
  const playlistId = "PLHTYw29YMtzY";
  const videoId = "abcdefghijk";
  const pageData = {
    metadata: {
      playlistMetadataRenderer: { title: "RnB Collection" }
    },
    contents: [{
      playlistVideoRenderer: {
        videoId,
        title: { runs: [{ text: "Playlist song" }] },
        lengthText: { simpleText: "3:45" }
      }
    }]
  };
  const html = `<script>var ytInitialData = ${JSON.stringify(pageData)};</script>`;
  global.fetch = async (input) => {
    const url = new URL(input);
    if (
      url.pathname === "/youtube/v3/playlists" ||
      url.pathname === "/youtube/v3/playlistItems" ||
      url.pathname === "/youtube/v3/videos"
    ) {
      return { ok: false, status: 403, text: async () => "API unavailable" };
    }
    if (url.hostname === "www.youtube.com" && url.pathname === "/playlist") {
      assert.equal(url.searchParams.get("list"), playlistId);
      return { ok: true, text: async () => html };
    }
    throw new Error(`Unexpected request: ${url.href}`);
  };

  try {
    const tracks = await resolveTracks(`https://music.youtube.com/playlist?list=${playlistId}`);
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].title, "Playlist song");
    assert.equal(tracks[0].url, `https://www.youtube.com/watch?v=${videoId}`);
    assert.equal(tracks[0].playlistTitle, "RnB Collection");
  } finally {
    global.fetch = originalFetch;
  }
});

test("does not treat an inaccessible playlist page as a direct audio URL", async () => {
  const playlistId = "PLHTYw29YMtzY";
  global.fetch = async (input) => {
    const url = new URL(input);
    if (url.hostname === "www.googleapis.com") {
      return { ok: false, status: 403, text: async () => "API unavailable" };
    }
    if (url.hostname === "www.youtube.com" && url.pathname === "/playlist") {
      throw new TypeError("fetch failed");
    }
    throw new Error(`Unexpected request: ${url.href}`);
  };

  try {
    await assert.rejects(
      resolveTracks(`https://music.youtube.com/playlist?list=${playlistId}`),
      /Tidak dapat memuat playlist YouTube/
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("resolves playlist video metadata through the Data API", async () => {
  const playlistId = "PLabcdefghijk";
  const videoId = "abcdefghijk";
  global.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/youtube/v3/playlists") {
      return {
        ok: true,
        json: async () => ({
          items: [{
            snippet: { title: "Uploads playlist" },
            contentDetails: { itemCount: 1 }
          }]
        })
      };
    }
    if (url.pathname === "/youtube/v3/playlistItems") {
      return {
        ok: true,
        json: async () => ({
          items: [{
            contentDetails: { videoId },
            snippet: {
              title: "YouTube Video",
              thumbnails: { medium: { url: "https://example.com/fallback-thumbnail.jpg" } }
            }
          }]
        })
      };
    }
    if (url.pathname === "/youtube/v3/videos") {
      assert.equal(url.searchParams.get("id"), videoId);
      return {
        ok: true,
        json: async () => ({
          items: [{
            id: videoId,
            snippet: {
              title: "Correct video title",
              thumbnails: { high: { url: "https://example.com/video-thumbnail.jpg" } }
            },
            contentDetails: { duration: "PT2M22S" }
          }]
        })
      };
    }
    throw new Error(`Unexpected request: ${url.href}`);
  };

  try {
    const [track] = await resolveYouTubePlaylist(
      `https://www.youtube.com/playlist?list=${playlistId}`,
      "requester"
    );
    assert.equal(track.title, "Correct video title");
    assert.equal(track.duration, 142);
    assert.equal(track.durationFormatted, "02:22");
    assert.equal(track.thumbnail, "https://example.com/video-thumbnail.jpg");
    assert.equal(track.playlistTitle, "Uploads playlist");
  } finally {
    global.fetch = originalFetch;
  }
});

test("keeps playlist tracks playable when video metadata is unavailable", async () => {
  const playlistId = "PLabcdefghijk";
  const videoId = "abcdefghijk";
  const pageData = {
    metadata: {
      playlistMetadataRenderer: { title: "Uploads playlist" }
    }
  };
  const html = `<script>var ytInitialData = ${JSON.stringify(pageData)};</script><div>"videoId":"${videoId}"</div>`;
  global.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/youtube/v3/playlists" || url.pathname === "/youtube/v3/videos") {
      return { ok: false, status: 403, text: async () => "API unavailable" };
    }
    if (url.pathname === "/youtube/v3/playlistItems") {
      return { ok: false, status: 403, text: async () => "API unavailable" };
    }
    if (url.hostname === "www.youtube.com" && url.pathname === "/playlist") {
      return { ok: true, text: async () => html };
    }
    throw new Error(`Unexpected request: ${url.href}`);
  };

  try {
    const tracks = await resolveYouTubePlaylist(
      `https://www.youtube.com/playlist?list=${playlistId}`,
      "requester"
    );
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].url, `https://www.youtube.com/watch?v=${videoId}`);
    assert.equal(tracks[0].isPlaylist, true);
  } finally {
    global.fetch = originalFetch;
  }
});
