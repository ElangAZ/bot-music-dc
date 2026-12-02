require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");
const { configureOpusEncoder, FastPcmVolumeTransform } = require("../src/music-manager");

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
    ["complexity", 4010, 3]
  ]);
});

test("FastPcmVolumeTransform scales signed 16-bit PCM accurately across odd chunk boundaries", async () => {
  const vt = new FastPcmVolumeTransform(0.5);
  const input = Buffer.alloc(6);
  input.writeInt16LE(1000, 0);
  input.writeInt16LE(-2000, 2);
  input.writeInt16LE(32000, 4);

  const chunks = [];
  vt.on("data", (chunk) => chunks.push(chunk));

  // Feed across odd byte splits to verify carry-byte handling
  vt.write(input.subarray(0, 3));
  vt.write(input.subarray(3));
  vt.end();

  await new Promise((resolve) => vt.on("end", resolve));
  const out = Buffer.concat(chunks);
  assert.equal(out.length, 6);
  assert.equal(out.readInt16LE(0), 500);
  assert.equal(out.readInt16LE(2), -1000);
  assert.equal(out.readInt16LE(4), 16000);
});

test("keeps compatible encoders working when they do not expose bitrate controls", () => {
  assert.doesNotThrow(() => configureOpusEncoder({}));
});
