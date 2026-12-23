const REMIND_AFTER = 120_000;
const MERGE_WITHIN = 10_000;

/** Decides when to make a sound: once per alert, and once more if it is still waiting after two minutes. */
class Chime {
  #alerts = new Map(); // key → { since, ringsLeft }
  #lastRing = -Infinity;

  /** quiet: muted. A need is quiet by itself while the user is looking at the program it came from. */
  tick({ needs, quiet }, now) {
    const keys = new Set(needs.map((need) => need.key));
    for (const key of this.#alerts.keys()) if (!keys.has(key)) this.#alerts.delete(key);

    let due = false;
    for (const { key, quiet: seen } of needs) {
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
    if (!due || now - this.#lastRing < MERGE_WITHIN) return false;
    this.#lastRing = now;
    return true;
  }
}

module.exports = { Chime };
