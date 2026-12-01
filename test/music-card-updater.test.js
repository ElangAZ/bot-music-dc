const test = require("node:test");
const assert = require("node:assert/strict");
const { createMusicCardUpdater } = require("../src/music-card-updater");

test("concurrent card updates share one message and apply in order", async () => {
  const updates = [];
  let sends = 0;
  const channel = {
    messages: {
      async edit(messageId, nextPayload) {
        updates.push({ messageId, ...nextPayload });
        return { id: messageId };
      },
      async delete() {}
    },
    async send(payload) {
      sends += 1;
      return { id: "card-message", payload };
    }
  };
  const queue = {
    guildId: "guild-test",
    cardGeneration: 1,
    textChannel: channel
  };
  const update = createMusicCardUpdater({ error: assert.fail });

  await Promise.all([
    update(queue, { content: "first" }, 1),
    update(queue, { content: "second" }, 1)
  ]);

  assert.equal(sends, 1);
  assert.deepEqual(updates, [{ messageId: "card-message", content: "second" }]);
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
      messages: {
        async delete(messageId) {
          assert.equal(messageId, "old-card");
          operations.push("delete");
        },
        async edit() {
          assert.fail("a successfully deleted card must not be edited");
        }
      },
      async send(payload) {
        operations.push("send");
        return { id: "new-card", payload };
      }
    }
  };
  oldMessage.id = "old-card";
  const update = createMusicCardUpdater({ error: assert.fail });

  const updated = await update(queue, { content: "player card" }, 3, { replace: true });

  assert.equal(updated, true);
  assert.deepEqual(operations, ["delete", "send"]);
  assert.notEqual(queue.cardMessage, oldMessage);
  assert.deepEqual(queue.cardMessage.payload, { content: "player card" });
});

test("edits cached messages through the channel manager when their channel is uncached", async () => {
  const edits = [];
  const oldMessage = {
    id: "existing-card",
    async edit() {
      throw new Error("Message.edit must not be used when the channel is uncached");
    },
    async delete() {
      throw new Error("Message.delete must not be used when the channel is uncached");
    }
  };
  const queue = {
    guildId: "guild-test",
    cardGeneration: 1,
    cardMessage: oldMessage,
    textChannel: {
      messages: {
        async edit(messageId, payload) {
          edits.push({ messageId, payload });
          return { id: messageId, payload };
        },
        async delete() {}
      },
      async send() {
        assert.fail("existing card should be edited instead of replaced");
      }
    }
  };
  const update = createMusicCardUpdater({ error: assert.fail });

  const updated = await update(queue, { content: "updated card" }, 1);

  assert.equal(updated, true);
  assert.deepEqual(edits, [{ messageId: "existing-card", payload: { content: "updated card" } }]);
  assert.deepEqual(queue.cardMessage, { id: "existing-card", payload: { content: "updated card" } });
});
