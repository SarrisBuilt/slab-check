// Fields save themselves as they are edited. Per card and field, one save runs at a time and the newest value always goes out.

/** save(cardId, field, value) sends one value. */
export function createSaves(save) {
  const lines = new Map(); // "card:field" → { cardId, value, unsent, running, cancelled }

  /** Sends until nothing newer is waiting. Resolves to false when the card was deleted meanwhile. */
  async function flush(key, line) {
    let error = null; line.running = true;
    while (line.unsent && !line.cancelled) {
      line.unsent = false; error = null;
      try { await save(line.cardId, key.slice(line.cardId.length + 1), line.value); } catch (e) { error = e; } // a newer value may still get through
    }
    line.running = false;
    if (line.cancelled) return false;
    if (error) throw error; // the line stays, so that what was typed is not lost
    lines.delete(key); return true;
  }
  return {
    /** Takes a new value. Returns the promise of the save it started, or null when the one already running will send it. */
    set(cardId, field, value) {
      const key = `${cardId}:${field}`, line = lines.get(key) ?? { cardId, running: false, cancelled: false };
      lines.set(key, Object.assign(line, { value, unsent: true }));
      return line.running ? null : flush(key, line);
    },
    /** { value, running } for an edit the server does not have yet, else undefined. When not running, its save has failed. */
    pending: (cardId, field) => lines.get(`${cardId}:${field}`),
    /** Forgets everything still waiting for a card that was deleted. */
    cancel(cardId) { for (const [key, line] of lines) if (line.cardId === cardId) { line.cancelled = true; lines.delete(key); } },
  };
}
