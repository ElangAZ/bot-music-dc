require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");

process.env.DISCORD_TOKEN ||= "test-discord-token";
const { createSoundCloudAdapter } = require("../src/audio-source");

test("resolves and streams a SoundCloud track after initializing its client ID", async () => {
  const calls = [];
  const audioStream = new PassThrough();
  const soundCloudInfo = {
    type: "track",
    name: "Test SoundCloud track",
    user: { name: "Test artist" },
    permalink: "https://soundcloud.com/artist/song",
    durationInMs: 125000,
    thumbnail: "https://example.com/cover.jpg"
  };
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      calls.push("get-client-id");
      return "test-client-id";
    },
    async setToken(token) {
      calls.push(["set-token", token.soundcloud.client_id]);
    },
    async so_validate(url) {
      assert.equal(url, "https://soundcloud.com/artist/song");
      calls.push("validate");
      return "track";
    },
    async soundcloud() {
      return soundCloudInfo;
    },
    async stream_from_info(info) {
      assert.equal(info, soundCloudInfo);
      calls.push("stream-from-info");
      return { stream: audioStream, type: "arbitrary" };
    }
  });

  try {
    const track = await adapter.resolve("https://soundcloud.com/artist/song", "requester");
    assert.equal(track.title, "Test SoundCloud track");
    assert.equal(track.artist, "Test artist");
    assert.equal(track.duration, 125);
    assert.equal(track.durationFormatted, "02:05");
    assert.equal(track.thumbnail, "https://example.com/cover.jpg");
    assert.equal(track.source, "soundcloud");
    assert.equal(track.soundCloudInfo, soundCloudInfo);
    assert.equal(Object.keys(track).includes("soundCloudInfo"), false);

    const streamInfo = await adapter.stream(track.soundCloudInfo);
    assert.equal(streamInfo.stream, audioStream);
    assert.equal(streamInfo.type, "arbitrary");
    assert.deepEqual(calls, [
      "get-client-id",
      ["set-token", "test-client-id"],
      "validate",
      "stream-from-info"
    ]);
  } finally {
    audioStream.destroy();
  }
});

test("rejects SoundCloud playlists with an explicit unsupported message", async () => {
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      return "test-client-id";
    },
    async setToken() {},
    async so_validate() {
      return "playlist";
    },
    async soundcloud() {
      assert.fail("playlist metadata should not be requested");
    },
    async stream_from_info() {
      assert.fail("playlists are not streamable as tracks");
    }
  });

  await assert.rejects(
    adapter.resolve("https://soundcloud.com/artist/sets/playlist"),
    /Link playlist SoundCloud belum didukung/
  );
});
