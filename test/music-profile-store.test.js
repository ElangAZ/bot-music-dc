const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createMusicProfileStore } = require("../src/music-profile-store");

test("stores per-user listening time and top tracks across restarts", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "millea-profile-"));
  try {
    const track = { title: "Lagu Satu", url: "https://audio.example/one" };
    const store = createMusicProfileStore(dataDir);
    store.recordPlay("guild-a", "user-a", track);
    store.recordListeningTime("guild-a", "user-a", track, 3661);
    store.recordPlay("guild-a", "user-a", { title: "Lagu Dua", url: "https://audio.example/two" });
    store.recordListeningTime("guild-a", "user-a", { title: "Lagu Dua", url: "https://audio.example/two" }, 60);

    const reloaded = createMusicProfileStore(dataDir);
    const profile = reloaded.getProfile("guild-a", "user-a");
    assert.equal(profile.listeningSeconds, 3721);
    assert.equal(profile.playCount, 2);
    assert.equal(profile.tracks[0].title, "Lagu Satu");
    assert.equal(profile.tracks[0].playCount, 1);
    assert.deepEqual(reloaded.getProfile("guild-b", "user-a"), {
      listeningSeconds: 0,
      playCount: 0,
      tracks: []
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("does not add invalid or zero-length playback segments", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "millea-profile-"));
  try {
    const store = createMusicProfileStore(dataDir);
    const track = { title: "Lagu" };
    assert.equal(store.recordListeningTime("guild-a", "user-a", track, 0), false);
    assert.equal(store.recordListeningTime("guild-a", "user-a", track, Number.NaN), false);
    assert.deepEqual(store.getProfile("guild-a", "user-a"), {
      listeningSeconds: 0,
      playCount: 0,
      tracks: []
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
