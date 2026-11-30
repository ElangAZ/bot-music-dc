const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldRunHostingSync, runGitAsync } = require("../src/hosting-sync");

test("hosting sync mendeteksi hosting dan tidak mengulang startup sync", () => {
  assert.equal(shouldRunHostingSync({}), false);
  assert.equal(shouldRunHostingSync({ SERVER_MEMORY: "1024" }), true);
  assert.equal(shouldRunHostingSync({ AUTO_UPDATE: "1" }), true);
  assert.equal(shouldRunHostingSync({ SERVER_MEMORY: "1024", MILLEA_GIT_SYNCED: "1" }), false);
  assert.equal(shouldRunHostingSync({ AUTO_UPDATE: "1", MILLEA_GIT_SYNCED: "1" }), false);
});

test("hosting sync menjalankan pemeriksaan Git secara asynchronous", async () => {
  const version = await runGitAsync(process.cwd(), ["--version"]);
  assert.match(version, /git version/i);
});
