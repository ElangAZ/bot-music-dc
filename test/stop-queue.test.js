require("dotenv").config();
const assert = require("node:assert/strict");
const { createMusicManager } = require("../src/music-manager");

const logs = [];
const logger = { log: (...a) => logs.push(a.join(" ")), error: (...a) => logs.push(a.join(" ")) };
const music = createMusicManager({ allowedHosts: [], logger });
assert.equal(music.getQueue("guild-default").loopMode, "queue", "loop default harus mengulang antrean");
const q = music.getQueue("guild-test", { autoplay: true, loopMode: "track" });

// Simulasikan antrean berisi 3 lagu + lagu sedang diputar
q.tracks.push(
  { title: "Lagu 2", source: "youtube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa" },
  { title: "Lagu 3", source: "youtube", url: "https://www.youtube.com/watch?v=bbbbbbbbbbb" }
);
q.current = { title: "Lagu 1", source: "youtube", url: "https://www.youtube.com/watch?v=ccccccccccc" };
q.preloadedAutoplay = { title: "Autoplay", source: "youtube", url: "https://www.youtube.com/watch?v=ddddddddddd" };

music.stop("guild-test");

// Cek sinkron
assert.equal(q.tracks.length, 0, "tracks harus kosong setelah stop");
assert.equal(q.current, null, "current harus null setelah stop");
assert.equal(q.preloadedAutoplay, null, "preloadedAutoplay harus null setelah stop");
assert.equal(q.stopRequested, true, "stopRequested harus true setelah stop");
console.log("STOP langsung mengosongkan antrean: OK");

// Simulasikan event Idle dari player setelah stop -> tidak boleh menambah lagu
q.player.emit("stateChange", { status: 2 }, { status: 1 });
setTimeout(() => {
  assert.equal(q.tracks.length, 0, "Idle setelah stop tidak boleh mengisi antrean");
  assert.equal(q.current, null, "Idle setelah stop tidak boleh memutar lagu");
  console.log("Idle setelah stop tidak mengisi ulang antrean: OK");
}, 100);
