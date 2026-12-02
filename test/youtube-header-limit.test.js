require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const {
  fetchYouTubePage,
  installYouTubeHeaderLimit
} = require("../src/audio-source");

test("raises the response-header limit only for YouTube HTTPS requests", () => {
  const requests = [];
  const httpsModule = {
    request(options, callback) {
      requests.push({ options, callback });
      return options;
    }
  };
  const callback = () => {};

  installYouTubeHeaderLimit(httpsModule);

  httpsModule.request({ hostname: "www.youtube.com", path: "/results" }, callback);
  httpsModule.request({ hostname: "api.spotify.com", path: "/v1/tracks" }, callback);

  assert.equal(requests[0].options.maxHeaderSize, 64 * 1024);
  assert.equal(requests[0].callback, callback);
  assert.equal(requests[1].options.maxHeaderSize, undefined);
});

test("fetches YouTube pages with a larger Undici response-header limit", async () => {
  const server = createServer((_request, response) => {
    response.setHeader("x-large", "x".repeat(20_000));
    response.end("playlist page");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const response = await fetchYouTubePage(`http://127.0.0.1:${server.address().port}/playlist`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "playlist page");
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
