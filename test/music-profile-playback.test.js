require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");
const { AudioPlayerStatus } = require("@discordjs/voice");
const { createMusicManager } = require("../src/music-manager");

test("playback segments exclude time spent paused", () => {
  const music = createMusicManager({
    allowedHosts: [],
    logger: { log() {}, error() {} }
  });
  const queue = music.getQueue("guild-test");
  queue.current = { title: "Lagu", requesterId: "user-test" };
  const segments = [];
  music.events.on("playbackSegment", (segment) => segments.push(segment));
  const originalNow = Date.now;
  let now = 1000;
  Date.now = () => now;

  try {
    queue.player.emit("stateChange",
      { status: AudioPlayerStatus.Idle },
      { status: AudioPlayerStatus.Playing });
    now += 5000;
    queue.player.emit("stateChange",
      { status: AudioPlayerStatus.Playing },
      { status: AudioPlayerStatus.Paused });
    now += 60000;
    queue.player.emit("stateChange",
      { status: AudioPlayerStatus.Paused },
      { status: AudioPlayerStatus.Playing });
    now += 2000;
    queue.player.emit("stateChange",
      { status: AudioPlayerStatus.Playing },
      { status: AudioPlayerStatus.Idle });
  } finally {
    Date.now = originalNow;
  }

  assert.deepEqual(segments.map(({ seconds }) => seconds), [5, 2]);
});
