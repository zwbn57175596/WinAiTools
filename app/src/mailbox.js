const fs = require("node:fs");
const path = require("node:path");

const REQUEST_STALE = 10_000;
const BROKEN_FILE_KEPT = 10_000;

/** The overlay's side of the shared folder. The hooks' side is hooks/overlay_ipc.py. */
class Mailbox {
  #root;
  #handlers;
  #version;
  #requests = new Map(); // id → { mtime, changedAt, answered }
  #broken = new Map(); // event file name → when it was first seen
  #finished = new Set(); // "folder/name" of files that are dealt with but could not be deleted yet

  constructor(root, handlers, version = "") {
    this.#root = root;
    this.#version = version;
    this.#handlers = handlers;
    for (const folder of ["events", "requests", "answers"]) fs.mkdirSync(path.join(root, folder), { recursive: true });
    for (const name of fs.readdirSync(path.join(root, "answers"))) this.#remove("answers", name);
  }

  /** `now` only has to move forward; it is never compared with file times, which follow another clock. */
  poll(now) {
    this.#pollEvents(now);
    this.#pollRequests(now);
  }

  beat() {
    try {
      this.#write("app.json", { v: 1, version: this.#version });
    } catch {
      // A hook is reading it right now. The next beat is soon enough.
    }
  }

  /** False if nobody is waiting for this answer any more, or if it could not be written; then try again. */
  answer(id, action, extra = {}) {
    if (!this.waits(id)) return false;
    try {
      this.#write(path.join("answers", `${id}.json`), { ...extra, v: 1, id, action });
    } catch {
      return false;
    }
    this.#requests.get(id).answered = true;
    return true;
  }

  /** Whether a hook still waits for this answer. */
  waits(id) {
    const request = this.#requests.get(id);
    return Boolean(request) && !request.answered && fs.existsSync(path.join(this.#root, "requests", `${id}.json`));
  }

  close() {
    fs.rmSync(path.join(this.#root, "app.json"), { force: true });
  }

  #pollEvents(now) {
    for (const name of this.#list("events")) {
      const event = this.#read("events", name);
      if (event) {
        this.#remove("events", name);
        this.#broken.delete(name);
        this.#handlers.onEvent(event);
      } else if (!this.#broken.has(name)) {
        this.#broken.set(name, now);
      } else if (now - this.#broken.get(name) >= BROKEN_FILE_KEPT) {
        this.#remove("events", name);
        this.#broken.delete(name);
      }
    }
  }

  #pollRequests(now) {
    const present = new Set();
    const arrived = [];
    for (const name of this.#list("requests")) {
      const id = name.slice(0, -".json".length);
      let mtime;
      try {
        mtime = fs.statSync(path.join(this.#root, "requests", name)).mtimeMs;
      } catch {
        continue; // removed since we listed it
      }
      let known = this.#requests.get(id);
      if (!known) {
        const request = this.#read("requests", name);
        if (request?.id !== id) continue;
        known = { mtime, changedAt: now, answered: false };
        this.#requests.set(id, known);
        arrived.push(request);
      } else if (known.mtime !== mtime) {
        known.mtime = mtime;
        known.changedAt = now;
      }
      if (now - known.changedAt >= REQUEST_STALE) this.#remove("requests", name);
      else present.add(id);
    }
    for (const id of this.#requests.keys()) {
      if (present.has(id)) continue;
      this.#requests.delete(id);
      this.#handlers.onDrop(id);
    }
    // After the drops: a new wait replaces the old one.
    for (const request of arrived) this.#handlers.onRequest(request);
  }

  #list(folder) {
    let names;
    try {
      names = fs.readdirSync(path.join(this.#root, folder)).filter((name) => name.endsWith(".json")).sort();
    } catch {
      return [];
    }
    for (const key of this.#finished) {
      const [where, name] = key.split("/");
      if (where !== folder) continue;
      if (names.includes(name)) this.#remove(folder, name);
      else this.#finished.delete(key);
    }
    return names.filter((name) => !this.#finished.has(`${folder}/${name}`));
  }

  #read(folder, name) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(this.#root, folder, name), "utf8"));
      return data && typeof data === "object" ? data : null;
    } catch {
      return null;
    }
  }

  #write(name, data) {
    const target = path.join(this.#root, name);
    const tmp = target.replace(/\.json$/, ".tmp");
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, target);
  }

  #remove(folder, name) {
    try {
      fs.rmSync(path.join(this.#root, folder, name), { force: true });
    } catch {
      // Windows refuses while something has it open. Every later poll tries again.
      this.#finished.add(`${folder}/${name}`);
    }
  }
}

module.exports = { Mailbox };
