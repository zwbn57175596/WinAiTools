const { ideOf } = require("./ide");
const { isQuestion, lastParagraph } = require("./question");

const STALE_AFTER = 30 * 60_000;
const FORGET_AFTER = 24 * 60 * 60_000;
const ORPHAN_AFTER = 60_000;
const LEAVE_AFTER = 30 * 60_000; // conversations in an IDE are never closed, so a finished one has to leave by itself
const UNHEARD_AFTER = 5 * 60_000; // whoever watches the sessions says every minute that they are alive
const IDLE_AFTER = 30 * 60_000;
const SAME_CALL = 2000; // the report of a call may arrive after the alert that it needs approval
const LEVEL_ORDER = { need: 0, busy: 1, done: 2, stale: 3 };

const projectOf = (cwd) => cwd.split("/").filter(Boolean).at(-1) ?? "未知项目";
const oneLine = (text) => text.replace(/\s+/g, " ").trim().slice(0, 300);
const str = (value) => (typeof value === "string" ? value : "");

/**
 * Everything known about the running sessions, and what the overlay should show.
 *
 * A session is waiting ("need") while it has an alert or an undismissed permission or
 * question card. Otherwise its own activity ("busy" or "done") decides. A card can be
 * "released": the overlay can no longer answer it, but the terminal is still waiting.
 * A reply card can be "kept": no hook waits for it, the reply is typed into the terminal.
 * A session is "idle" when it finished a while ago and nobody needs to do anything about it.
 * An alert with a digest is about one tool call that only the terminal can approve.
 */
class Store {
  #sessions = new Map();
  #alertCount = 0;
  #finishCount = 0;

  /** `awake` is a clock that stands still while the computer sleeps. */
  event(event, now, awake = now) {
    if (event.kind === "alive" && event.session) {
      this.#alive(event, now, awake);
      return;
    }
    const handler = {
      start: () => {},
      end: (s) => this.#sessions.delete(s.id),
      prompt: (s) => {
        // Also sent when a subagent reports back, so other subagents' requests must survive it.
        s.cards = s.cards.filter((card) => card.type !== "reply");
        if (!s.alert?.agent) s.alert = null;
        this.#working(s, { text: "开始处理" }, now);
      },
      tool: (s) => this.#working(s, event, now),
      settled: (s) => {
        s.cards = s.cards.filter((card) => card.type !== "permission" || card.digest !== event.digest);
        this.#working(s, event, now);
      },
      interrupted: (s) => {
        s.alert = null;
        s.cards = [];
        this.#activity(s, "done", "已中断", now);
      },
      failure: (s) => this.#alert(s, `接口报错：${str(event.text)}`, now),
      attention: (s) => {
        const hasCard = s.cards.some((card) => card.type !== "reply");
        const known = hasCard || (s.alert?.digest && !event.digest); // Claude Code's own notification says less
        if (event.reason !== "permission_prompt" || !known) this.#alert(s, str(event.text) || "在等你处理", now, event);
      },
      stop: (s) => this.#stopped(s, event, now),
      cleared: (s) => { // an approval prompt is gone while the main session itself is idle
        s.cards = s.cards.filter((card) => !card.released);
        if (s.alert?.reason !== "permission_prompt") return;
        s.alert = null;
        if (event.background) this.#activity(s, "busy", "后台任务还在跑", now);
      },
    }[event.kind];
    if (!handler || !event.session) return;
    if (event.kind === "end" && !this.#sessions.has(event.session)) return;
    handler(this.#session(event, now));
  }

  request(request, now) {
    const s = this.#session(request, now);
    if (s.cards.some((card) => card.id === request.id)) return;
    if (s.alert?.reason === "permission_prompt") s.alert = null;
    if (request.type !== "reply" && !request.agent) s.level = "busy"; // it is in the middle of a tool call
    if (request.type === "reply") s.cards = s.cards.filter((card) => !card.kept);
    s.cards.push({
      id: request.id, type: request.type, since: now, dismissed: false, released: false, kept: false,
      digest: request.digest, agent: str(request.agent),
      tool: str(request.tool), detail: str(request.detail),
      questions: Array.isArray(request.questions) ? request.questions : [],
    });
  }

  /** The reply box stays when its hook ends. It goes when the session goes on, which every agent reports. */
  keep(id) {
    const { card } = this.#find(id);
    if (card) card.kept = true;
  }

  keeps(id) {
    return Boolean(this.#find(id).card?.kept);
  }

  /** The session that a reply box belongs to, or undefined if it is gone. */
  replyTo(id) {
    const { s, card } = this.#find(id);
    return card?.type === "reply" ? s.id : undefined;
  }

  /** The hook stopped waiting without an answer from the overlay. */
  dropRequest(id, now) {
    const { s, card } = this.#find(id);
    if (!card || card.kept) return;
    if (card.type !== "reply") {
      card.released = true;
      return;
    }
    s.cards = s.cards.filter((other) => other !== card);
    if (!s.source && !s.cards.some((other) => other.type === "reply")) s.orphanSince = now; // other agents report every end
  }

  /** The user acted on a card. */
  answered(id, action, now) {
    const { s, card } = this.#find(id);
    if (!card) return;
    if (action === "release") {
      card.released = !card.kept;
      return;
    }
    s.cards = s.cards.filter((other) => other !== card);
    if (card.agent) return; // the main session is no further than before
    if (card.type === "reply") s.alert = null;
    this.#activity(s, "busy", card.type === "reply" ? "收到你的回复" : s.text, now);
  }

  /** Returns the ids of the hooks to let go of: the user is not going to answer here. */
  dismiss(session, now) {
    const s = this.#sessions.get(session);
    if (!s) return [];
    const text = this.#need(s)?.text ?? s.text;
    s.seen = now;
    s.alert = null;
    for (const card of s.cards) card.dismissed = true;
    this.#activity(s, "done", text, now);
    const holding = s.cards.filter((card) => this.#holds(s, card));
    for (const card of holding) card.released = true;
    return holding.map((card) => card.id);
  }

  /**
   * Where a session runs, or null. tty is the number of its terminal, null if no tab is known to show it.
   * app is the identifier of the program, known on macOS only.
   */
  about(session) {
    const s = this.#sessions.get(session);
    return s ? { source: s.source, tty: s.tty, app: s.app, cwd: s.cwd, folder: s.cwd ? projectOf(s.cwd) : "" } : null;
  }

  /** A key for each session whose turn is over, new for every turn. */
  finishes() {
    return [...this.#sessions.values()].map((s) => s.finish).filter(Boolean);
  }

  view(now, awake = now) {
    for (const s of this.#sessions.values()) {
      const orphaned = s.orphanSince !== null && s.level !== "busy" && now - s.orphanSince >= ORPHAN_AFTER;
      const left = ideOf(s) && s.level === "done" && !this.#need(s) && now - s.seen >= LEAVE_AFTER;
      const gone = s.heard === null ? orphaned || now - s.seen >= FORGET_AFTER : awake - s.heard >= UNHEARD_AFTER;
      if (gone || left) this.#sessions.delete(s.id);
    }
    const inOrder = [...this.#sessions.values()].map((s) => this.#row(s, now));
    const rows = [...inOrder].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || (a.level === "need" ? a.since - b.since : 0));
    const waiting = rows.filter((row) => row.level === "need");
    const [first] = waiting;
    return {
      pill: inOrder.filter((row) => !row.idle).map((row) => row.level),
      banner: first
        ? { session: first.session, project: first.label, text: first.text, since: first.since, more: waiting.length - 1 }
        : null,
      rows,
      needs: waiting.map((row) => ({ key: this.#need(this.#sessions.get(row.session)).key, session: row.session })),
    };
  }

  /** Its process is still there. That says nothing about what it does, so it may well be stale. */
  #alive(event, now, awake) {
    const known = this.#sessions.has(event.session);
    const s = known ? this.#sessions.get(event.session) : this.#session(event, now);
    if (!known) s.text = "空闲";
    s.heard = awake;
  }

  #session(message, now) {
    let s = this.#sessions.get(message.session);
    if (!s) {
      s = {
        id: message.session, cwd: "", title: "", level: "done", text: "", closing: "",
        since: now, seen: now, alert: null, cards: [], orphanSince: null, heard: null, tty: null, app: "", finish: "",
        source: str(message.source), // "" is Claude Code
      };
      this.#sessions.set(s.id, s);
    }
    s.cwd ||= str(message.cwd); // the first one: Claude may change directory later
    s.title = str(message.title) || s.title;
    s.tty = Number.isInteger(message.tty) && message.tty >= 0 ? message.tty : null; // it may be resumed elsewhere
    s.app = str(message.app);
    s.seen = now;
    s.orphanSince = null;
    return s;
  }

  /**
   * Whether a session is held up until its hook is let go of, although the user will not answer here.
   * Claude Code's reply hook waits in the background. VS Code shows a question of Copilot only after the hook.
   */
  #holds(s, card) {
    return !card.kept && !card.released && { agy: "reply", Copilot: "question" }[s.source] === card.type;
  }

  #find(id) {
    for (const s of this.#sessions.values()) {
      const card = s.cards.find((other) => other.id === id);
      if (card) return { s, card };
    }
    return {};
  }

  #activity(s, level, text, now) {
    if (s.level !== level) s.since = now;
    s.level = level;
    s.text = text;
  }

  #working(s, event, now) {
    const agent = str(event.agent);
    s.cards = s.cards.filter((card) => !card.released || card.agent !== agent); // whoever asked has moved on
    const settled = s.alert?.digest && this.#settles(s.alert, event, now);
    if (settled) s.alert = null;
    if (agent) { // a subagent's work says nothing about what the main session waits for
      if (settled) this.#activity(s, "busy", s.text, now);
      return;
    }
    if (!s.alert?.digest) s.alert = null;
    s.finish = "";
    this.#activity(s, "busy", str(event.text) || s.text, now);
  }

  /** Whether the call that an alert is about has been dealt with. A refusal shows only in what the agent does next. */
  #settles(alert, event, now) {
    if (event.digest) return event.digest === alert.digest;
    return alert.agent === str(event.agent) && now - alert.since >= SAME_CALL;
  }

  #stopped(s, event, now) {
    const text = str(event.text);
    s.closing = lastParagraph(text);
    if (!s.alert?.agent) s.alert = null;
    s.cards = s.cards.filter((card) => card.type === "reply" || card.agent);
    s.finish = event.background ? "" : `finish-${++this.#finishCount}`;
    if (isQuestion(text)) this.#alert(s, s.closing, now);
    else if (event.background) this.#activity(s, "busy", "后台任务还在跑", now);
    else {
      s.since = now;
      this.#activity(s, "done", s.closing || "已完成", now);
    }
  }

  #alert(s, text, now, { reason = "", digest = "", agent } = {}) {
    s.alert = { key: `alert-${++this.#alertCount}`, text, since: now, reason, digest: str(digest), agent: digest ? str(agent) : "" };
    s.level = "done";
  }

  #need(s) {
    const card = s.cards.find((other) => other.type !== "reply" && !other.dismissed);
    if (card) return { key: card.id, text: cardText(card), since: card.since };
    return s.alert;
  }

  #row(s, now) {
    const need = this.#need(s);
    const stale = !need && s.level === "busy" && now - s.seen >= STALE_AFTER;
    const level = need ? "need" : stale ? "stale" : s.level;
    const project = projectOf(s.cwd);
    const idle = level === "done" && !ideOf(s) && now - s.since >= IDLE_AFTER; // those in an IDE leave by themselves
    return {
      session: s.id, source: s.source, project, label: this.#label(s, project), level, idle,
      text: oneLine(need?.text ?? s.text), since: need?.since ?? s.since, card: this.#card(s),
    };
  }

  #card(s) {
    const usable = s.cards.filter((other) => !other.released);
    const decisions = usable.filter((other) => other.type !== "reply");
    const card = decisions.find((other) => !other.dismissed) ?? decisions[0]
      ?? (s.level === "busy" ? undefined : usable[0]);
    if (!card) return null;
    const { type, id, tool, detail, questions } = card;
    return { type, id, tool, detail, questions, holds: this.#holds(s, card), text: type === "reply" ? s.alert?.text ?? s.closing : "" };
  }

  #label(s, project) {
    const twin = [...this.#sessions.values()].some((other) => other !== s && projectOf(other.cwd) === project);
    return twin ? `${project} · ${s.title || s.id.slice(0, 4)}` : project;
  }
}

function cardText(card) {
  if (card.type === "question") return str(card.questions[0]?.question) || "有问题要你选";
  return `${card.tool}：${card.detail.trim().split("\n")[0]}`;
}

module.exports = { Store };
