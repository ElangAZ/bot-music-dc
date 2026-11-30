const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSettingsStore } = require("../src/settings-store");

test("new guilds default to queue loop without overriding saved choices", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "music-bot-settings-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = createSettingsStore(dataDir);
  assert.equal(store.get("new-guild").loopMode, "queue");

  store.update("new-guild", { loopMode: "off" });
  assert.equal(createSettingsStore(dataDir).get("new-guild").loopMode, "off");
});
