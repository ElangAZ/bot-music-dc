const test = require("node:test");
const assert = require("node:assert/strict");
const { createMusicCardUpdater } = require("../src/music-card-updater");

test("concurrent card updates share one message and apply in order", async () => {
  const updates = [];
  let sends = 0;
  const queue = {
    guildId: "guild-test",
    cardGeneration: 1,
    textChannel: {
      async send(payload) {
        sends += 1;
        return {
          async edit(nextPayload) {
            updates.push(nextPayload);
          }
        };
      }
    }
  };
  const update = createMusicCardUpdater({ error: assert.fail });

  await Promise.all([
    update(queue, { content: "first" }, 1),
    update(queue, { content: "second" }, 1)
  ]);

  assert.equal(sends, 1);
  assert.deepEqual(updates, [{ content: "second" }]);
});

test("stale card updates are ignored after a newer generation starts", async () => {
  let sends = 0;
  const queue = {
    guildId: "guild-test",
    cardGeneration: 1,
    textChannel: {
      async send() {
        sends += 1;
      }
    }
  };
  const update = createMusicCardUpdater({ error: assert.fail });
  const staleUpdate = update(queue, { content: "stale" }, 1);
  queue.cardGeneration = 2;
  await staleUpdate;

  assert.equal(sends, 0);
});

test("moving the player card deletes the old card before sending its replacement", async () => {
  const operations = [];
  const oldMessage = {
    async delete() {
      operations.push("delete");
    }
  };
  const queue = {
    guildId: "guild-test",
    cardGeneration: 3,
    cardMessage: oldMessage,
    textChannel: {
      async send(payload) {
        operations.push("send");
        return { payload };
      }
    }
  };
  const update = createMusicCardUpdater({ error: assert.fail });

  const updated = await update(queue, { content: "player card" }, 3, { replace: true });

  assert.equal(updated, true);
  assert.deepEqual(operations, ["delete", "send"]);
  assert.notEqual(queue.cardMessage, oldMessage);
  assert.deepEqual(queue.cardMessage.payload, { content: "player card" });
});
