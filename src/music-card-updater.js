function createMusicCardUpdater(logger) {
  return function updateMusicCard(queue, payload, generation, { replace = false } = {}) {
    const applyUpdate = async () => {
      if (queue.cardGeneration !== generation) return false;

      if (replace && queue.cardMessage) {
        const oldMessage = queue.cardMessage;
        try {
          await oldMessage.delete();
        } catch (error) {
          if (error.code !== 10008) {
            logger.error(`[${queue.guildId}] Gagal memindahkan kartu musik:`, error);
            await oldMessage.edit(payload);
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
        await queue.cardMessage.edit(payload);
        return true;
      } catch (error) {
        if (error.code !== 10008) throw error;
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
