require("dotenv").config();
const test = require("node:test");
const assert = require("node:assert/strict");
const { installYouTubeHeaderLimit } = require("../src/audio-source");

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
