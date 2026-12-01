require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");
const { configureOpusEncoder } = require("../src/music-manager");

test("configures bitrate and reduces complexity when the encoder supports it", () => {
  const calls = [];
  const encoder = {
    setBitrate: (bitrate) => calls.push(["bitrate", bitrate]),
    encoder: {
      applyEncoderCTL: (...args) => calls.push(["complexity", ...args])
    }
  };

  configureOpusEncoder(encoder);

  assert.deepEqual(calls, [
    ["bitrate", 64_000],
    ["complexity", 4010, 6]
  ]);
});

test("keeps compatible encoders working when they do not expose bitrate controls", () => {
  assert.doesNotThrow(() => configureOpusEncoder({}));
});
