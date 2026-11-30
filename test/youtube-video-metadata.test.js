const test = require("node:test");
const assert = require("node:assert/strict");

const originalDiscordToken = process.env.DISCORD_TOKEN;
const originalYoutubeApiKey = process.env.YOUTUBE_API_KEY;
const originalFetch = global.fetch;
process.env.DISCORD_TOKEN ||= "test-discord-token";
process.env.YOUTUBE_API_KEY = "test-youtube-api-key";

const { resolveTracks } = require("../src/audio-source");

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
