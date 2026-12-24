const REMIND_AFTER = 120_000;
const MERGE_WITHIN = 10_000; // of the same kind: several sessions often want something, or finish, together
const ONE_SOUND = 2000; // of any kind

/** Decides when to make a sound: once per alert, and once more if it is still waiting after two minutes; once per finished turn. */
class Chime {
  #alerts = new Map(); // key → { since, ringsLeft }
  #finished = new Set(); // keys of finished turns that were already dealt with
  #lastRing = { need: -Infinity, finish: -Infinity };

  /**
   * quiet: muted. A need is quiet by itself while the user is looking at where it came from; null: not known yet.
   * A finish is quiet if the user does not want to hear about those.
   */
  tick({ needs, finishes = [], quiet }, now) {
    const keys = new Set(needs.map((need) => need.key));
    for (const key of this.#alerts.keys()) if (!keys.has(key)) this.#alerts.delete(key);

    const due = { need: false, finish: false };
    for (const { key, quiet: seen } of needs) {
      if (seen === null) continue;
      const hush = quiet || Boolean(seen);
      const alert = this.#alerts.get(key) ?? { since: now, ringsLeft: 2 };
      this.#alerts.set(key, alert);
      if (alert.ringsLeft === 2) {
        alert.ringsLeft = 1;
        due.need ||= !hush;
      } else if (alert.ringsLeft === 1 && now - alert.since >= REMIND_AFTER && !hush) {
        // While quiet the reminder stays pending, so it still comes once the user walks away.
        alert.ringsLeft = 0;
        due.need = true;
      }
    }
    for (const { key, quiet: unwanted } of finishes) {
      if (!this.#finished.has(key)) due.finish ||= !quiet && !unwanted;
    }
    this.#finished = new Set(finishes.map((finish) => finish.key));
    // A finished turn must not swallow the alert that follows it: nobody would notice that something waits.
    if (now - Math.max(this.#lastRing.need, this.#lastRing.finish) < ONE_SOUND) return false;
    const rings = ["need", "finish"].filter((kind) => due[kind] && now - this.#lastRing[kind] >= MERGE_WITHIN);
    for (const kind of rings) this.#lastRing[kind] = now;
    return rings.length > 0;
  }
}

module.exports = { Chime };
