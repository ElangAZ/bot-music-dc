const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const REPO_URL = "https://github.com/ElangAZ/bot-music-dc.git";
const GITHUB_COMMIT_API = "https://api.github.com/repos/ElangAZ/bot-music-dc/commits/main";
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

function runGitAsync(root, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd: root,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 30_000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout = `${stdout}${chunk}`.slice(-8000);
    });
    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-8000);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timeout);
      if (timedOut) {
        reject(new Error(`git ${args.join(" ")} timed out after 30 seconds`));
        return;
      }
      if (status !== 0) {
        const detail = (stderr || stdout).trim();
        reject(new Error(`git ${args.join(" ")} gagal${detail ? `: ${detail.slice(0, 300)}` : ""}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

function startHostingSyncWatcher(root, entry) {
  let syncInProgress = false;
  let cachedLocalCommit = "";
  let cachedEtag = "";
  let tick = 0;

  console.log(`[hosting-sync] Pemantauan GitHub aktif (cek tiap ${SYNC_INTERVAL_MS / 1000} detik).`);
  setInterval(async () => {
    if (syncInProgress) return;
    syncInProgress = true;
    tick += 1;
    try {
      if (!cachedLocalCommit) {
        cachedLocalCommit = await runGitAsync(root, ["rev-parse", "HEAD"]);
      }

      let remoteCommit = "";
      try {
        const headers = {
          Accept: "application/vnd.github.sha",
          "User-Agent": "millea-hosting-sync"
        };
        if (cachedEtag) headers["If-None-Match"] = cachedEtag;
        const response = await fetch(GITHUB_COMMIT_API, {
          headers,
          signal: AbortSignal.timeout(8000)
        });
        if (response.status === 304) return;
        if (response.ok) {
          cachedEtag = response.headers.get("etag") || cachedEtag;
          remoteCommit = (await response.text()).trim();
        }
      } catch {
        // Fallback ke git ls-remote hanya jika API gagal
      }

      if (!remoteCommit) {
        if (tick % 5 !== 0) return;
        const remoteLine = await runGitAsync(root, ["ls-remote", "origin", "refs/heads/main"]);
        remoteCommit = remoteLine.split(/\s+/)[0] || "";
      }

      if (!remoteCommit || cachedLocalCommit === remoteCommit) return;

      await runGitAsync(root, ["fetch", "origin", "main"]);
      await runGitAsync(root, ["checkout", "-B", "main", "origin/main"]);
      await runGitAsync(root, ["reset", "--hard", "origin/main"]);
      console.log(`[hosting-sync] Commit baru tersedia (${remoteCommit.slice(0, 7)}), restart bot...`);
      process.exit(RESTART_EXIT_CODE);
    } catch (error) {
      console.warn(`[hosting-sync] Pemeriksaan update gagal: ${error.message}`);
    } finally {
      syncInProgress = false;
    }
  }, SYNC_INTERVAL_MS).unref();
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
module.exports.runGitAsync = runGitAsync;
