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
    thumbnail: "https://example.com/cover.jpg",
    formats: [{ format: { protocol: "hls" } }]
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
      return {
        stream: audioStream,
        type: "arbitrary",
        url: "https://playback.media-streaming.soundcloud.cloud/playlist.m3u8"
      };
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
    assert.equal(streamInfo.inputUrl, "https://playback.media-streaming.soundcloud.cloud/playlist.m3u8");
    assert.equal(streamInfo.type, "arbitrary");
    assert.equal(audioStream.destroyed, true);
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

test("tries alternate SoundCloud formats when the preferred format returns 404", async () => {
  const calls = [];
  const audioStream = new PassThrough();
  const soundCloudInfo = {
    type: "track",
    formats: [
      { format: { protocol: "hls" } },
      { format: { protocol: "hls" } },
      { format: { protocol: "hls" } }
    ]
  };
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      return "test-client-id";
    },
    async setToken() {},
    async stream_from_info(info, options) {
      assert.equal(info, soundCloudInfo);
      calls.push(options.quality);
      if (options.quality === 2) throw new Error("Got 404 from the request");
      return {
        stream: audioStream,
        type: "arbitrary",
        url: "https://playback.media-streaming.soundcloud.cloud/playlist.m3u8"
      };
    }
  });

  try {
    const result = await adapter.stream(soundCloudInfo);
    assert.equal(result.inputUrl, "https://playback.media-streaming.soundcloud.cloud/playlist.m3u8");
    assert.equal(result.type, "arbitrary");
    assert.deepEqual(calls, [2, 1]);
    assert.equal(audioStream.destroyed, true);
  } finally {
    audioStream.destroy();
  }
});

test("resolves SoundCloud playlists and preserves track order and playlist metadata", async () => {
  const resolvedUrl = "https://soundcloud.com/artist/sets/mix";
  const playlistTracks = Array.from({ length: 3 }, (_, index) => ({
    type: "track",
    name: `Track ${index + 1}`,
    user: { name: "Artist" },
    permalink: `https://soundcloud.com/artist/track-${index + 1}`,
    durationInSec: 60 + index,
    formats: [{ format: { protocol: "hls" } }]
  }));
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      return "test-client-id";
    },
    async setToken() {},
    async so_validate(url) {
      assert.equal(url, resolvedUrl);
      return "playlist";
    },
    async soundcloud(url) {
      assert.equal(url, resolvedUrl);
      return {
        type: "playlist",
        name: "Your Mix 1",
        url: "https://api.soundcloud.com/playlists/123",
        tracksCount: playlistTracks.length,
        async all_tracks() {
          return playlistTracks;
        }
      };
    }
  });

  const tracks = await adapter.resolve(resolvedUrl, "requester");
  assert.deepEqual(tracks.map((track) => track.title), ["Track 1", "Track 2", "Track 3"]);
  assert.deepEqual(tracks.map((track) => track.playlistIndex), [1, 2, 3]);
  assert.equal(tracks[0].playlistTitle, "Your Mix 1");
  assert.equal(tracks[0].playlistUrl, resolvedUrl);
  assert.equal(tracks[0].playlistTotal, 3);
  assert.equal(tracks[0].playlistAdded, 3);
  assert.equal(tracks[1].requester, "requester");
  assert.equal(tracks[0].soundCloudInfo, playlistTracks[0]);
});

test("resolves SoundCloud short links before fetching playlist metadata", async () => {
  const resolvedUrl = "https://soundcloud.com/artist/sets/mix";
  let fetchedUrl;
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      return "test-client-id";
    },
    async setToken() {},
    async so_validate(url) {
      assert.equal(url, resolvedUrl);
      return "playlist";
    },
    async soundcloud() {
      return {
        type: "playlist",
        name: "Mix",
        tracksCount: 1,
        async all_tracks() {
          return [{
            type: "track",
            name: "Track",
            formats: [{ format: { protocol: "hls" } }]
          }];
        }
      };
    }
  }, async (url, options) => {
    fetchedUrl = url;
    assert.equal(options.redirect, "follow");
    return {
      ok: true,
      url: resolvedUrl,
      body: { async cancel() {} }
    };
  });

  const tracks = await adapter.resolve("https://on.soundcloud.com/example", "requester");
  assert.equal(fetchedUrl, "https://on.soundcloud.com/example");
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].playlistTitle, "Mix");
});

test("resolves SoundCloud Discover system mixes through the SoundCloud API", async () => {
  const mixUrl = "https://soundcloud.com/discover/sets/your-moods:1534307924:1";
  const trackEntries = [
    { kind: "track", id: 101 },
    { kind: "track", id: 202 },
    { kind: "track", id: 303 }
  ];
  const details = trackEntries.map((entry) => ({
    kind: "track",
    id: entry.id,
    title: `Track ${entry.id}`,
    permalink_url: `https://soundcloud.com/artist/track-${entry.id}`,
    duration: 90_000,
    artwork_url: "https://example.com/cover.jpg",
    user: { username: "Artist" },
    media: { transcodings: [{ url: "https://api.soundcloud.com/media/track" }] }
  }));
  const fetchCalls = [];
  class MockSoundCloudTrack {
    constructor(track) {
      this.name = track.title;
      this.type = "track";
      this.permalink = track.permalink_url;
      this.durationInMs = track.duration;
      this.user = { name: track.user.username };
      this.thumbnail = track.artwork_url;
      this.formats = track.media.transcodings;
    }
  }
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      return "test-client-id";
    },
    async setToken() {},
    async so_validate(url) {
      assert.equal(url, mixUrl);
      return false;
    },
    async soundcloud() {
      assert.fail("system mixes use the SoundCloud API resolver");
    },
    SoundCloudTrack: MockSoundCloudTrack
  }, async (url) => {
    const requestUrl = new URL(url);
    fetchCalls.push(requestUrl);
    if (requestUrl.pathname.endsWith("/resolve")) {
      return {
        ok: true,
        async json() {
          return {
            kind: "system-playlist",
            title: "Your Mix 1",
            permalink_url: mixUrl,
            tracks: trackEntries
          };
        }
      };
    }
    return {
      ok: true,
      async json() {
        return details.slice().reverse();
      }
    };
  });

  const tracks = await adapter.resolve(mixUrl, "requester");
  assert.deepEqual(tracks.map((track) => track.title), ["Track 101", "Track 202", "Track 303"]);
  assert.deepEqual(fetchCalls.map((url) => url.pathname), [
    "/resolve",
    "/tracks"
  ]);
  assert.equal(fetchCalls[0].searchParams.get("url"), mixUrl);
  assert.equal(fetchCalls[1].searchParams.get("ids"), "101,202,303");
  assert.equal(tracks[0].playlistTitle, "Your Mix 1");
  assert.equal(tracks[0].playlistIndex, 1);
  assert.equal(tracks[2].playlistIndex, 3);
  assert.equal(tracks[0].playlistTotal, 3);
  assert.equal(tracks[0].soundCloudInfo.type, "track");
});

test("limits SoundCloud mixes to the queue playlist maximum", async () => {
  const playlistTracks = Array.from({ length: 105 }, (_, index) => ({
    type: "track",
    name: `Track ${index + 1}`,
    formats: [{ format: { protocol: "hls" } }]
  }));
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      return "test-client-id";
    },
    async setToken() {},
    async so_validate() {
      return "playlist";
    },
    async soundcloud() {
      return {
        type: "playlist",
        name: "Large Mix",
        tracksCount: playlistTracks.length,
        async all_tracks() {
          return playlistTracks;
        }
      };
    }
  });

  const tracks = await adapter.resolve("https://soundcloud.com/artist/sets/mix", "requester");
  assert.equal(tracks.length, 100);
  assert.equal(tracks[99].playlistIndex, 100);
  assert.equal(tracks[0].playlistTotal, 105);
  assert.equal(tracks[0].playlistAdded, 100);
});

test("rejects SoundCloud playlists with no public playable tracks", async () => {
  const adapter = createSoundCloudAdapter({
    async getFreeClientID() {
      return "test-client-id";
    },
    async setToken() {},
    async so_validate() {
      return "playlist";
    },
    async soundcloud() {
      return {
        type: "playlist",
        async all_tracks() {
          return [];
        }
      };
    }
  });

  await assert.rejects(
    adapter.resolve("https://soundcloud.com/artist/sets/playlist"),
    /tidak memiliki track publik yang bisa diputar/
  );
});
