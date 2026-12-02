require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DISCORD_TOKEN ||= "test-discord-token";
const {
  extractSpotifyEmbedCollectionTracks,
  extractSpotifyEmbedMetadata,
  findSpotifyYouTubeMatch,
  getSpotifyYouTubeMatch
} = require("../src/audio-source");

test("resolves Spotify embed playlist entries in order when API track access is unavailable", () => {
  const url = "https://open.spotify.com/playlist/playlistid?si=test";
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: "playlist",
              name: "14",
              id: "playlistid",
              trackList: [
                {
                  entityType: "track",
                  uri: "spotify:track:trackone",
                  title: "Love Shine",
                  subtitle: "LEEHEESANG",
                  duration: 266499,
                  isPlayable: true
                },
                {
                  entityType: "track",
                  uri: "spotify:track:tracktwo",
                  title: "Unavailable song",
                  subtitle: "Artist",
                  duration: 100000,
                  isPlayable: false
                },
                {
                  entityType: "track",
                  uri: "spotify:track:trackthree",
                  title: "EVERYTHING",
                  subtitle: "The Black Skirts",
                  duration: 293000,
                  isPlayable: true
                }
              ]
            }
          }
        }
      }
    }
  })}</script>`;

  const tracks = extractSpotifyEmbedCollectionTracks(html, url, "requester");
  assert.deepEqual(tracks.map((track) => track.title), [
    "LEEHEESANG - Love Shine",
    "The Black Skirts - EVERYTHING"
  ]);
  assert.deepEqual(tracks.map((track) => track.url), [
    "https://open.spotify.com/track/trackone",
    "https://open.spotify.com/track/trackthree"
  ]);
  assert.equal(tracks[0].query, "LEEHEESANG Love Shine official audio");
  assert.equal(tracks[0].playlistTitle, "14");
  assert.equal(tracks[0].playlistUrl, "https://open.spotify.com/playlist/playlistid");
  assert.equal(tracks[0].playlistIndex, 1);
  assert.equal(tracks[1].playlistIndex, 2);
  assert.equal(tracks[0].playlistTotal, 3);
  assert.equal(tracks[0].playlistAdded, 2);
  assert.equal(tracks[1].requester, "requester");
});

test("reads exact artist, title, and duration from Spotify embed metadata", () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: "track",
              name: "okay.",
              artists: [{ name: "Tenxi" }],
              duration: 119248
            }
          }
        }
      }
    }
  })}</script>`;

  assert.deepEqual(extractSpotifyEmbedMetadata(html), {
    name: "okay.",
    artists: ["Tenxi"],
    duration: 119248
  });
});

test("chooses the YouTube result matching Spotify title, artist, and duration", () => {
  const wrongResult = {
    title: "Midnight City (Cover)",
    author: { name: "Random Cover Channel" },
    seconds: 244,
    url: "https://youtube.com/watch?v=wrong"
  };
  const matchingResult = {
    title: "M83 - Midnight City (Official Audio)",
    author: { name: "M83" },
    seconds: 245,
    url: "https://youtube.com/watch?v=matching"
  };

  assert.equal(
    getSpotifyYouTubeMatch([wrongResult, matchingResult], {
      title: "M83 - Midnight City",
      trackName: "Midnight City",
      artist: "M83",
      duration: 244
    }),
    matchingResult
  );
});

test("rejects a YouTube result that does not match the Spotify track", () => {
  assert.equal(
    getSpotifyYouTubeMatch([{
      title: "Midnight City (Live Cover)",
      author: { name: "Unknown Artist" },
      seconds: 600
    }], {
      title: "M83 - Midnight City",
      trackName: "Midnight City",
      artist: "M83",
      duration: 244
    }),
    null
  );
});

test("handles accented titles and omits duration scoring when metadata is missing", () => {
  const matchingResult = {
    title: "Beyoncé - Déjà Vu",
    author: { name: "Beyoncé" },
    seconds: 0
  };

  assert.equal(
    getSpotifyYouTubeMatch([matchingResult], {
      title: "Beyoncé - Déjà Vu",
      trackName: "Déjà Vu",
      artist: "Beyoncé",
      duration: 215
    }),
    matchingResult
  );
});

test("retries Spotify searches with normalized artist separators when the first query has no match", async () => {
  const track = {
    title: "Rizky Febian, Ziva Magnolya - Terlukis Indah",
    trackName: "Terlukis Indah",
    artist: "Rizky Febian,\u00a0Ziva Magnolya",
    query: "Rizky Febian,\u00a0Ziva Magnolya Terlukis Indah official audio",
    duration: 227
  };
  const queries = [];
  const match = await findSpotifyYouTubeMatch(track, async (query) => {
    queries.push(query);
    if (queries.length === 1) return { videos: [] };
    return {
      videos: [{
        title: "Rizky Febian & Ziva Magnolya - Terlukis Indah (Official Music Video)",
        author: { name: "Rizky Febian" },
        seconds: 228,
        url: "https://youtube.com/watch?v=matching"
      }]
    };
  });

  assert.equal(queries.length, 2);
  assert.equal(queries[1], "Rizky Febian Ziva Magnolya Terlukis Indah official audio");
  assert.equal(match.url, "https://youtube.com/watch?v=matching");
});
