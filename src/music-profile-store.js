const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function createMusicProfileStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, "music-profiles.json");
  let data = { guilds: {} };

  if (fs.existsSync(filePath)) {
    data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!data || typeof data !== "object" || !data.guilds || typeof data.guilds !== "object") {
      throw new Error("File profil musik tidak berisi objek JSON yang valid.");
    }
  }

  function persist() {
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tempPath, filePath);
  }

  function getProfileData(guildId, userId) {
    data.guilds[guildId] ??= { users: {} };
    data.guilds[guildId].users[userId] ??= {
      listeningSeconds: 0,
      playCount: 0,
      tracks: {}
    };
    return data.guilds[guildId].users[userId];
  }

  function getTrackData(profile, track) {
    const trackId = crypto
      .createHash("sha256")
      .update(track.url || track.title)
      .digest("hex");
    profile.tracks[trackId] ??= {
      title: track.title.slice(0, 256),
      listeningSeconds: 0,
      playCount: 0
    };
    profile.tracks[trackId].title = track.title.slice(0, 256);
    return profile.tracks[trackId];
  }

  return {
    recordPlay(guildId, userId, track) {
      if (!guildId || !userId || typeof track?.title !== "string" || !track.title.trim()) return false;
      const profile = getProfileData(guildId, userId);
      profile.playCount += 1;
      getTrackData(profile, track).playCount += 1;
      persist();
      return true;
    },

    recordListeningTime(guildId, userId, track, seconds) {
      if (!guildId || !userId || typeof track?.title !== "string" || !track.title.trim()) return false;
      if (!Number.isFinite(seconds) || seconds <= 0) return false;
      const profile = getProfileData(guildId, userId);
      profile.listeningSeconds += seconds;
      getTrackData(profile, track).listeningSeconds += seconds;
      persist();
      return true;
    },

    getProfile(guildId, userId) {
      const profile = data.guilds[guildId]?.users?.[userId];
      if (!profile) {
        return { listeningSeconds: 0, playCount: 0, tracks: [] };
      }
      return {
        listeningSeconds: profile.listeningSeconds,
        playCount: profile.playCount,
        tracks: Object.values(profile.tracks)
          .map((track) => ({ ...track }))
          .sort((a, b) => b.listeningSeconds - a.listeningSeconds)
      };
    }
  };
}

module.exports = { createMusicProfileStore };
