const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO_URL = "https://github.com/ElangAZ/bot-music-dc.git";
const SYNC_FLAG = "MILLEA_GIT_SYNCED";

function shouldRunHostingSync(env = process.env) {
  // Torchlite menyetel SERVER_MEMORY. Flag mencegah loop setelah restart internal.
  return Boolean(env.SERVER_MEMORY) && env[SYNC_FLAG] !== "1";
}

function runGit(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} gagal${detail ? `: ${detail.slice(0, 300)}` : ""}`);
  }
  return (result.stdout || "").trim();
}

/**
 * Sync repo otomatis dari GitHub saat berjalan di hosting.
 * Dipanggil sebelum dotenv/config dimuat. Jika berhasil, proses di-restart
 * sekali dengan flag agar kode terbaru yang dipakai.
 */
function syncHostingRepo() {
  if (!shouldRunHostingSync()) return false;

  const root = path.resolve(__dirname, "..");
  const entry = path.join(root, "src", "index.js");

  try {
    if (spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, stdio: "ignore" }).status !== 0) {
      console.warn("[hosting-sync] Folder bukan git repo, lewati auto-sync.");
      return false;
    }

    runGit(root, ["remote", "set-url", "origin", REPO_URL]);
    runGit(root, ["fetch", "origin", "main"]);
    runGit(root, ["checkout", "-B", "main", "origin/main"]);
    runGit(root, ["reset", "--hard", "origin/main"]);

    const commit = runGit(root, ["rev-parse", "--short", "HEAD"]);
    console.log(`[hosting-sync] Updated ke commit ${commit}`);

    const child = spawnSync(process.execPath, [entry, ...process.argv.slice(2)], {
      cwd: root,
      env: { ...process.env, [SYNC_FLAG]: "1" },
      stdio: "inherit"
    });

    if (child.error) throw child.error;
    process.exit(child.status ?? 0);
  } catch (error) {
    console.warn(`[hosting-sync] Auto-sync dilewati: ${error.message}`);
    return false;
  }
}

module.exports = syncHostingRepo;
module.exports.syncHostingRepo = syncHostingRepo;
module.exports.shouldRunHostingSync = shouldRunHostingSync;
