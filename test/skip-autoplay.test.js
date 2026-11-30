require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMusicManager } = require("../src/music-manager");

test("skipping an idle/buffering track requests autoplay when the queue is empty", () => {
  let recommendations = 0;
  const music = createMusicManager({
    allowedHosts: [],
    logger: { log() {}, error() {} },
    getAutoplayRecommendation: async () => {
      recommendations += 1;
      return null;
    }
  });
  const queue = music.getQueue("guild-test", { autoplay: true });
  queue.current = {
    title: "Lagu sekarang",
    url: "https://audio.example/current"
  };

  assert.equal(music.skip("guild-test"), true);
  assert.equal(recommendations, 1);
  assert.equal(queue.current, null);
});
