require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DISCORD_TOKEN ||= "test-discord-token";
const { getSpotifyYouTubeMatch } = require("../src/audio-source");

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
