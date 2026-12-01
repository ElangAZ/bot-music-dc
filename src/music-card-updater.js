function createMusicCardUpdater(logger) {
  return function updateMusicCard(queue, payload, generation, { replace = false } = {}) {
    const applyUpdate = async () => {
      if (queue.cardGeneration !== generation) return false;

      if (replace && queue.cardMessage) {
        const oldMessage = queue.cardMessage;
        try {
          await queue.textChannel.messages.delete(oldMessage.id);
        } catch (error) {
          if (error.code !== 10008) {
            logger.error(`[${queue.guildId}] Gagal memindahkan kartu musik:`, error);
            queue.cardMessage = await queue.textChannel.messages.edit(oldMessage.id, payload);
            return true;
          }
        }
        if (queue.cardMessage === oldMessage) queue.cardMessage = null;
        if (queue.cardGeneration !== generation) return false;
      }

      if (!queue.cardMessage) {
        queue.cardMessage = await queue.textChannel.send(payload);
        return true;
      }

      try {
        queue.cardMessage = await queue.textChannel.messages.edit(queue.cardMessage.id, payload);
        return true;
      } catch (error) {
        if (error.code !== 10008) throw error;
        queue.cardMessage = null;
        queue.cardMessage = await queue.textChannel.send(payload);
        return true;
      }
    };

    const previousUpdate = queue.cardUpdatePromise || Promise.resolve();
    const updatePromise = previousUpdate
      .catch((error) => logger.error(`[${queue.guildId}] Gagal memperbarui kartu musik:`, error))
      .then(applyUpdate);

    queue.cardUpdatePromise = updatePromise.catch((error) => {
      logger.error(`[${queue.guildId}] Gagal memperbarui kartu musik:`, error);
      return false;
    });
    return queue.cardUpdatePromise;
  };
}

module.exports = { createMusicCardUpdater };
