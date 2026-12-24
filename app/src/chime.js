const REMIND_AFTER = 120_000;
const MERGE_WITHIN = 10_000;

/** Decides when to make a sound: once per alert, and once more if it is still waiting after two minutes; once per finished turn. */
class Chime {
  #alerts = new Map(); // key → { since, ringsLeft }
  #finished = new Set(); // keys of finished turns that were already dealt with
  #lastRing = -Infinity;

  /**
   * quiet: muted. A need is quiet by itself while the user is looking at where it came from; null: not known yet.
   * A finish is quiet if the user does not want to hear about those.
   */
  tick({ needs, finishes = [], quiet }, now) {
    const keys = new Set(needs.map((need) => need.key));
    for (const key of this.#alerts.keys()) if (!keys.has(key)) this.#alerts.delete(key);

    let due = false;
    for (const { key, quiet: seen } of needs) {
      if (seen === null) continue;
      const hush = quiet || Boolean(seen);
      const alert = this.#alerts.get(key) ?? { since: now, ringsLeft: 2 };
      this.#alerts.set(key, alert);
      if (alert.ringsLeft === 2) {
        alert.ringsLeft = 1;
        due ||= !hush;
      } else if (alert.ringsLeft === 1 && now - alert.since >= REMIND_AFTER && !hush) {
        // While quiet the reminder stays pending, so it still comes once the user walks away.
        alert.ringsLeft = 0;
        due = true;
      }
    }
    for (const { key, quiet: unwanted } of finishes) {
      if (!this.#finished.has(key)) due ||= !quiet && !unwanted;
    }
    this.#finished = new Set(finishes.map((finish) => finish.key));
    if (!due || now - this.#lastRing < MERGE_WITHIN) return false;
    this.#lastRing = now;
    return true;
  }
}

module.exports = { Chime };
