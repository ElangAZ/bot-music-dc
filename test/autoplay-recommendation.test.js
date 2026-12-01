require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DISCORD_TOKEN ||= "test-discord-token";
const { getAutoplayRecommendation } = require("../src/audio-source");

test("uses YouTube-related tracks instead of guessing an artist from a video title", async () => {
  const track = {
    title: "Lagu Indonesia yang sedang diputar",
    source: "youtube",
    url: "https://www.youtube.com/watch?v=abcdefghijk"
  };
  const relatedTrack = {
    title: "Rekomendasi lagu Indonesia",
    url: "https://www.youtube.com/watch?v=lmnopqrstuv",
    lengthSeconds: 210,
    thumbnails: [{ url: "https://example.com/thumbnail.jpg" }]
  };
  let relatedUrl;

  const recommendation = await getAutoplayRecommendation(track, new Set(), {
    searchArtist: async () => {
      assert.fail("must not infer an artist from the video title");
    },
    getRelated: async (url) => {
      relatedUrl = url;
      return [relatedTrack];
    }
  });

  assert.equal(relatedUrl, track.url);
  assert.equal(recommendation.title, relatedTrack.title);
  assert.equal(recommendation.url, relatedTrack.url);
  assert.equal(recommendation.source, "youtube");
});
