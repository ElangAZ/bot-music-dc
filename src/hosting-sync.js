const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO_URL = "https://github.com/ElangAZ/bot-music-dc.git";
const SYNC_FLAG = "MILLEA_GIT_SYNCED";
const SYNC_INTERVAL_MS = 60_000;
const RESTART_EXIT_CODE = 75;

function shouldRunHostingSync(env = process.env) {
  const isHosting = Boolean(env.SERVER_MEMORY) || env.AUTO_UPDATE === "1";
  return isHosting && env[SYNC_FLAG] !== "1";
}

function runGit(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} gagal${detail ? `: ${detail.slice(0, 300)}` : ""}`);
  }
  return (result.stdout || "").trim();
}

function startHostingSyncWatcher(root, entry) {
  let syncInProgress = false;

  console.log(`[hosting-sync] Pemantauan GitHub aktif (cek tiap ${SYNC_INTERVAL_MS / 1000} detik).`);
  setInterval(() => {
    if (syncInProgress) return;
    syncInProgress = true;
    try {
      runGit(root, ["fetch", "origin", "main"]);
      const localCommit = runGit(root, ["rev-parse", "HEAD"]);
      const remoteCommit = runGit(root, ["rev-parse", "origin/main"]);
      if (localCommit === remoteCommit) return;

      runGit(root, ["checkout", "-B", "main", "origin/main"]);
      runGit(root, ["reset", "--hard", "origin/main"]);
      console.log(`[hosting-sync] Commit baru tersedia (${remoteCommit.slice(0, 7)}), restart bot...`);
      process.exit(RESTART_EXIT_CODE);
    } catch (error) {
      console.warn(`[hosting-sync] Pemeriksaan update gagal: ${error.message}`);
    } finally {
      syncInProgress = false;
    }
  }, SYNC_INTERVAL_MS);
}

/**
 * Ambil kode terbaru saat startup dan pantau GitHub selama bot berjalan.
 */
function syncHostingRepo() {
  const isHosting = Boolean(process.env.SERVER_MEMORY) || process.env.AUTO_UPDATE === "1";
  if (!isHosting) return false;

  const root = path.resolve(__dirname, "..");
  const entry = path.join(root, "src", "index.js");

  if (process.env[SYNC_FLAG] === "1") {
    startHostingSyncWatcher(root, entry);
    return false;
  }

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
    console.log(`[hosting-sync] Sinkronisasi startup selesai di commit ${commit}, restart bot...`);
    while (true) {
      const child = spawnSync(process.execPath, [entry, ...process.argv.slice(2)], {
        cwd: root,
        env: { ...process.env, [SYNC_FLAG]: "1" },
        stdio: "inherit"
      });
      if (child.error) throw child.error;
      if (child.status === RESTART_EXIT_CODE) {
        console.log("[hosting-sync] Menjalankan ulang bot dengan commit terbaru...");
        continue;
      }
      process.exit(child.status ?? 0);
    }
  } catch (error) {
    console.warn(`[hosting-sync] Auto-sync dilewati: ${error.message}`);
    return false;
  }
}

module.exports = syncHostingRepo;
module.exports.syncHostingRepo = syncHostingRepo;
module.exports.shouldRunHostingSync = shouldRunHostingSync;
