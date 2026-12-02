const {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  createAudioPlayer,
  createAudioResource
} = require("@discordjs/voice");
const { EventEmitter } = require("node:events");
const { spawn, execSync } = require("node:child_process");
const fs = require("node:fs");
const { PassThrough } = require("node:stream");
const staticFfmpeg = require("ffmpeg-static");
const { openAudioStream, preResolveTrack, getAutoplayRecommendation } = require("./audio-source");

// Cari binary ffmpeg yang valid (baik dari ffmpeg-static maupun dari sistem OS hosting)
function getFfmpegBinary() {
  if (staticFfmpeg && fs.existsSync(staticFfmpeg)) {
    try {
      fs.accessSync(staticFfmpeg, fs.constants.X_OK);
      return staticFfmpeg;
    } catch {
      try {
        fs.chmodSync(staticFfmpeg, 0o755);
        return staticFfmpeg;
      } catch {
        // lanjut cek system ffmpeg
      }
    }
  }

  try {
    execSync("ffmpeg -version", { stdio: "ignore" });
    return "ffmpeg";
  } catch {
    return staticFfmpeg || "ffmpeg";
  }
}

const ffmpegExecutable = getFfmpegBinary();
const MAX_QUEUE_SIZE = 100;
const MAX_PLAYED_URLS = 500;
const OPUS_BITRATE = 64_000;
const OPUS_SET_COMPLEXITY_REQUEST = 4010;
const OPUS_COMPLEXITY = 6;
// Two seconds of 48 kHz, stereo, 16-bit PCM.
const PCM_BUFFER_HIGH_WATER_MARK = 48_000 * 4 * 2;

function configureOpusEncoder(encoder) {
  encoder?.setBitrate?.(OPUS_BITRATE);
  const nativeEncoder = encoder?.encoder;
  const applyEncoderCTL = nativeEncoder?.applyEncoderCTL || nativeEncoder?.encoderCTL;
  if (typeof applyEncoderCTL === "function") {
    applyEncoderCTL.call(nativeEncoder, OPUS_SET_COMPLEXITY_REQUEST, OPUS_COMPLEXITY);
  }
}

function createMusicManager({
  allowedHosts,
  logger,
  getAutoplayRecommendation: recommendAutoplay = getAutoplayRecommendation
}) {
  const queues = new Map();
  const events = new EventEmitter();

  function getQueue(guildId, defaults = {}) {
    let queue = queues.get(guildId);
    if (queue) return queue;

    const player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Play }
    });
    let playingSegment = null;
    player.on("stateChange", (oldState, newState) => {
      logger.log(`[${guildId}] AudioPlayer state: ${oldState.status} -> ${newState.status}`);
      if (newState.status === AudioPlayerStatus.Playing && oldState.status !== AudioPlayerStatus.Playing) {
        playingSegment = { track: queue.current, startedAt: Date.now() };
      } else if (oldState.status === AudioPlayerStatus.Playing && newState.status !== AudioPlayerStatus.Playing) {
        if (playingSegment?.track?.requesterId) {
          events.emit("playbackSegment", {
            guildId,
            track: playingSegment.track,
            seconds: (Date.now() - playingSegment.startedAt) / 1000
          });
        }
        playingSegment = null;
      }
    });
    queue = {
      guildId,
      player,
      connection: null,
      textChannel: null,
      voiceChannelId: null,
      voiceChannelName: null,
      voiceStarterId: null,
      voiceStarterName: null,
      tracks: [],
      current: null,
      lastTrack: null,
      preloadedAutoplay: null,
      currentResource: null,
      audioStream: null,
      process: null,
      pcmBuffer: null,
      generation: 0,
      skipCurrent: false,
      stopRequested: false,
      autoplay: Boolean(defaults.autoplay),
      loopMode: defaults.loopMode || "queue",
      volume: defaults.volume ?? 50,
      playedUrls: new Set()
    };
    queues.set(guildId, queue);

    player.on(AudioPlayerStatus.Idle, async () => {
      // Stop baru saja dipanggil: jangan tambahkan lagu apa pun (autoplay/loop) ke antrean
      if (queue.stopRequested) {
        queue.stopRequested = false;
        queue.skipCurrent = false;
        return;
      }

      const previous = queue.current;
      stopProcess(queue);
      queue.current = null;
      queue.currentResource = null;

      const skipped = queue.skipCurrent;
      queue.skipCurrent = false;

      await advanceAfterTrack(guildId, queue, previous, skipped);
    });

    player.on("error", (error) => {
      logger.error(`[${guildId}] Audio player error:`, error);
      queue.skipCurrent = true;
      player.stop(true);
    });

    return queue;
  }

  function rememberPlayedTrack(queue, track) {
    const addKey = (key) => {
      if (!key) return;
      if (queue.playedUrls.has(key)) queue.playedUrls.delete(key);
      queue.playedUrls.add(key);
      while (queue.playedUrls.size > MAX_PLAYED_URLS) {
        const oldest = queue.playedUrls.values().next().value;
        queue.playedUrls.delete(oldest);
      }
    };
    addKey(track.url);
    addKey(track.title?.toLowerCase());
  }

  function stopProcess(queue) {
    try {
      queue.audioStream?.destroy();
    } catch {
      // ignore
    }
    queue.audioStream = null;
    queue.pcmBuffer?.destroy();
    queue.pcmBuffer = null;
    if (!queue.process) return;
    try {
      queue.process.stdin?.destroy();
      queue.process.stdout?.destroy();
      queue.process.kill();
    } catch {
      // ignore
    }
    queue.process = null;
  }

  async function advanceAfterTrack(guildId, queue, previous, skipped) {
    if (previous) {
      queue.lastTrack = previous;
      rememberPlayedTrack(queue, previous);

      if (!skipped && queue.loopMode === "track") {
        queue.tracks.unshift(previous);
      } else if (!skipped && queue.loopMode === "queue") {
        queue.tracks.push(previous);
      } else if (queue.autoplay && queue.tracks.length === 0) {
        if (queue.preloadedAutoplay) {
          queue.tracks.push(queue.preloadedAutoplay);
          queue.preloadedAutoplay = null;
        } else {
          try {
            const nextTrack = await recommendAutoplay(previous, queue.playedUrls);
            if (nextTrack) queue.tracks.push(nextTrack);
          } catch (err) {
            logger.error(`[${guildId}] Autoplay failed:`, err);
          }
        }
      }
    }

    void playNext(guildId, queue);
  }

  async function playNext(guildId, queue) {
    if (queue.current || queue.tracks.length === 0) return;

    // Ada lagu baru yang diputar -> hapus penanda stop dari sesi sebelumnya
    queue.stopRequested = false;

    const track = queue.tracks.shift();
    queue.current = track;
    const generation = ++queue.generation;

    try {
      const audio = await openAudioStream(track, allowedHosts);
      if (generation !== queue.generation || queue.current !== track) {
        audio.stream?.destroy();
        return;
      }

      const ffmpegArgs = [
        "-hide_banner",
        "-loglevel", "error",
        "-threads", "1",
        ...(audio.inputUrl ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"] : []),
        "-i", audio.inputUrl || "pipe:0",
        "-vn",
        "-sn",
        "-dn",
        "-f", "s16le",
        "-ar", "48000",
        "-ac", "2",
        "pipe:1"
      ];

      const process = spawn(ffmpegExecutable, ffmpegArgs, {
        windowsHide: true,
        stdio: [audio.inputUrl ? "ignore" : "pipe", "pipe", "pipe"]
      });
      queue.process = process;
      queue.audioStream = audio.stream || null;
      const pcmBuffer = new PassThrough({ highWaterMark: PCM_BUFFER_HIGH_WATER_MARK });
      queue.pcmBuffer = pcmBuffer;
      process.stdout.pipe(pcmBuffer);

      let stderr = "";
      process.stderr.setEncoding("utf8");
      process.stderr.on("data", (chunk) => {
        stderr = `${stderr}${chunk}`.slice(-4000);
      });
      process.stdin?.on("error", (error) => {
        if (error.code !== "EPIPE") logger.error(`[${guildId}] FFmpeg input error:`, error);
      });
      process.on("error", (error) => {
        logger.error(`[${guildId}] FFmpeg process error:`, error);
        if (generation === queue.generation) {
          queue.skipCurrent = true;
          queue.player.stop(true);
        }
      });
      process.on("close", (code) => {
        if (code !== 0 && code !== null && generation === queue.generation && queue.current === track) {
          logger.error(`[${guildId}] FFmpeg exited with code ${code}: ${stderr.trim() || "no details"}`);
          queue.skipCurrent = true;
          queue.player.stop(true);
        }
      });
      if (audio.stream) {
        audio.stream.on("error", (error) => {
          logger.error(`[${guildId}] Audio stream error:`, error);
          if (generation === queue.generation) {
            queue.skipCurrent = true;
            queue.player.stop(true);
          }
        });
        audio.stream.pipe(process.stdin);
      }

      const resource = createAudioResource(pcmBuffer, {
        inputType: StreamType.Raw,
        inlineVolume: true
      });
      configureOpusEncoder(resource.encoder);
      resource.volume.setVolume(queue.volume / 100);
      queue.currentResource = resource;
      queue.player.play(resource);

      events.emit("trackStart", { guildId, queue, track });

      // Pre-resolve metadata YouTube lagu berikutnya di antrean agar jeda antar lagu minimal
      if (queue.tracks.length > 0 && !queue.tracks[0].actualYtUrl) {
        preResolveTrack(queue.tracks[0]).catch(() => {});
      }

      // Pre-fetch lagu Autoplay berikutnya di latar belakang (Background) agar transisi 0 delay
      if (queue.autoplay && queue.tracks.length === 0) {
        recommendAutoplay(track, queue.playedUrls)
          .then((pre) => {
            if (pre && generation === queue.generation) {
              queue.preloadedAutoplay = pre;
            }
          })
          .catch(() => {});
      }
    } catch (error) {
      if (generation !== queue.generation) return;
      logger.error(`[${guildId}] Tidak dapat memutar "${track.title}":`, error);
      queue.current = null;
      queue.skipCurrent = false;
      setTimeout(() => {
        if (generation === queue.generation) {
          void playNext(guildId, queue);
        }
      }, 1000);
    }
  }

  function addTrack(guildId, track, defaults) {
    const queue = getQueue(guildId, defaults);
    if (queue.tracks.length >= MAX_QUEUE_SIZE) {
      throw new Error(`Antrean penuh (maksimal ${MAX_QUEUE_SIZE} lagu).`);
    }
    queue.tracks.push(track);
    if (!queue.current) {
      void playNext(guildId, queue);
    }
    return queue;
  }

  function addTracks(guildId, tracks, defaults) {
    const queue = getQueue(guildId, defaults);
    const available = MAX_QUEUE_SIZE - queue.tracks.length;
    if (available <= 0) {
      throw new Error(`Antrean penuh (maksimal ${MAX_QUEUE_SIZE} lagu).`);
    }
    const added = tracks.slice(0, available);
    queue.tracks.push(...added);
    if (!queue.current) {
      void playNext(guildId, queue);
    }
    return { queue, count: added.length };
  }

  function removeTrack(guildId, index) {
    const queue = queues.get(guildId);
    if (!queue || queue.tracks.length === 0) return null;
    if (index < 0 || index >= queue.tracks.length) return null;
    const removed = queue.tracks.splice(index, 1);
    return removed[0] || null;
  }

  function skip(guildId) {
    const queue = queues.get(guildId);
    if (!queue || !queue.current) return false;
    queue.skipCurrent = true;
    queue.generation += 1;
    stopProcess(queue);
    if (queue.player.state.status === AudioPlayerStatus.Idle) {
      const previous = queue.current;
      queue.current = null;
      queue.currentResource = null;
      queue.skipCurrent = false;
      void advanceAfterTrack(guildId, queue, previous, true);
      return true;
    }
    queue.player.stop(true);
    return true;
  }

  function stop(guildId) {
    const queue = queues.get(guildId);
    if (!queue) return null;
    queue.tracks.length = 0;
    queue.lastTrack = null;
    queue.preloadedAutoplay = null;
    queue.skipCurrent = true;
    queue.stopRequested = true;
    queue.generation += 1;
    stopProcess(queue);
    queue.player.stop(true);
    queue.current = null;
    queue.currentResource = null;
    queue.voiceStarterId = null;
    queue.voiceStarterName = null;
    queue.voiceChannelId = null;
    queue.voiceChannelName = null;
    queue.connection?.destroy();
    queue.connection = null;
    return queue;
  }

  function setVolume(guildId, volume, defaults) {
    const queue = getQueue(guildId, defaults);
    queue.volume = volume;
    queue.currentResource?.volume?.setVolume(volume / 100);
    return queue;
  }

  function setAutoplay(guildId, enabled, defaults) {
    const queue = getQueue(guildId, defaults);
    queue.autoplay = enabled;
    return queue;
  }

  function setLoopMode(guildId, mode, defaults) {
    const queue = getQueue(guildId, defaults);
    queue.loopMode = mode;
    return queue;
  }

  return { addTrack, addTracks, removeTrack, getQueue, queues, setAutoplay, setLoopMode, setVolume, skip, stop, events };
}

module.exports = { createMusicManager, configureOpusEncoder, MAX_QUEUE_SIZE };
