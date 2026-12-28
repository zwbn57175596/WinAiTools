"use strict";
// Draws what the main process sends and reports what the user does. Text from sessions only
// ever goes through textContent.

const OPEN_AFTER = 300;
const CLOSE_AFTER = 400;
const CLICK_GUARD = 500; // a card that just appeared must not catch a click meant for something else
const PILL_DOTS = 8;
const SLIDE = { duration: 180, easing: "cubic-bezier(.2, .9, .3, 1)" };

const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const shell = $("shell");
const panel = $("panel");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

let view = { pill: [], banner: null, rows: [], autoHide: false };
let opened = false;
let selected = null; // { session, cardId, level, text }
let pointerInside = false;
let unfolded = false; // whether the idle sessions are listed one by one
let typing = false;
let interactive = false;
let openTimer = null;
let closeTimer = null;
let lastAlert = "";
let problem = ""; // why the last jump did not arrive
let sliding = []; // animations in and out of the screen edge
const drafts = new Map(); // session → unsent text

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function elapsed(since) {
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const pad = (n) => String(n).padStart(2, "0");
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function clock(since) {
  const node = el("time", { textContent: elapsed(since) });
  node.dataset.since = since;
  return node;
}

// --- drawing

function render() {
  const current = selected && view.rows.find((row) => row.session === selected.session);
  const sameCard = current && (current.card?.id ?? null) === selected.cardId;
  const changed = sameCard && !selected.cardId && (current.level !== selected.level || current.text !== selected.text);
  if (selected && (!sameCard || changed)) {
    stopTyping();
    selected = null;
  }
  if (!view.rows.length) close();

  const idle = view.autoHide ? "tucked" : "pill";
  setMode(opened ? "open" : view.banner ? "banner" : view.rows.length ? idle : "hidden");
  catchClicks();
  root.toggleAttribute("data-waiting", Boolean(view.banner));
  root.toggleAttribute("data-detail", Boolean(selected));

  drawPill();
  drawBanner();
  drawList();
  if (!selected) $("detail").replaceChildren();
  drawProblem();
}

function setMode(mode) {
  const before = root.dataset.mode;
  if (mode === before) return;
  for (const animation of sliding) animation.cancel(); // a half-finished one would squash what comes next
  sliding = [];
  const { offsetWidth: width, offsetHeight: height } = panel;
  root.dataset.mode = mode;
  if (reducedMotion.matches) return;
  if (mode === "tucked" && before !== "hidden") {
    sliding = [
      shell.animate([{ width: `${width}px` }, {}], SLIDE),
      panel.animate([{ height: `${height}px` }, {}], SLIDE),
    ];
  } else if (mode === "open" && before === "tucked") {
    sliding = [panel.animate([{ transform: "translateY(-100%)" }, {}], SLIDE)];
  }
}

function drawPill() {
  const shown = view.pill.length > PILL_DOTS ? view.pill.slice(0, PILL_DOTS - 1) : view.pill;
  const rest = view.pill.length - shown.length;
  const dots = shown.length ? shown : ["idle"]; // something to point at
  $("pill").replaceChildren(...dots.map((level) => el("i", { className: level })), ...(rest ? [`+${rest}`] : []));
}

function drawBanner() {
  const { banner } = view;
  if (!banner) {
    lastAlert = "";
    return $("banner").replaceChildren();
  }
  $("banner").replaceChildren(
    el("i", { className: "need" }),
    el("span", { className: "who", textContent: banner.project }),
    el("span", { className: "what", textContent: banner.text }),
    ...(banner.more ? [el("span", { className: "more", textContent: `还有 ${banner.more} 个` })] : []),
    clock(banner.since),
  );
  const alert = `${banner.session} ${banner.since}`;
  if (alert !== lastAlert && !opened) {
    shell.classList.remove("arrive");
    void shell.offsetWidth; // restart the animation
    shell.classList.add("arrive");
  }
  lastAlert = alert;
}

function drawList() {
  // Rows keep their element across updates: a click is lost when its target is replaced halfway.
  const list = $("list");
  const old = new Map([...list.children].map((node) => [node.dataset.session, node]));
  const isFolded = (row) => row.idle && !drafts.get(row.session);
  const idle = view.rows.filter(isFolded);
  const shown = view.rows.filter((row) => !isFolded(row));
  const nodes = shown.map((row) => drawRow(row, old));
  if (idle.length) {
    const fold = old.get("") ?? el("button", { className: "fold", onclick: () => { unfolded = !unfolded; render(); } });
    fold.dataset.session = "";
    fold.textContent = `${unfolded ? "▾" : "▸"} 空闲 ${idle.length} 个`;
    fold.setAttribute("aria-expanded", unfolded);
    nodes.push(fold, ...(unfolded ? idle.map((row) => drawRow(row, old)) : []));
  }
  for (const node of [...list.children]) if (!nodes.includes(node)) node.remove();
  nodes.forEach((node, i) => { if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null); });
}

function drawRow(row, old) {
  const node = old.get(row.session) ?? el("div", {},
    el("button", { className: "open" }),
    el("button", { className: "go", textContent: "跳转", onclick: () => jump(row.session) }));
  node.dataset.session = row.session;
  node.className = `row ${row.level}`;
  const [open] = node.children;
  open.onclick = () => select(row);
  open.replaceChildren(
    el("i", { className: row.level }),
    el("span", { className: "name" }, el("span", { textContent: row.label }), ...tag(row)),
    el("span", { className: "what", textContent: row.text }),
    clock(row.since));
  return node;
}

function tag({ source }) {
  return source ? [el("span", { className: "tag", textContent: source })] : [];
}

function select(row) {
  selected = { session: row.session, cardId: row.card?.id ?? null, level: row.level, text: row.text };
  const draw = { permission: drawPermission, question: drawQuestion, reply: drawReply }[row.card?.type] ?? drawPlain;
  $("detail").replaceChildren(
    el("div", { className: "head" },
      el("button", { className: "back", textContent: "‹ 列表", onclick: deselect }),
      el("strong", { textContent: row.label }),
      ...tag(row),
      clock(row.since)),
    ...draw(row),
  );
  render();
}

async function jump(session) {
  problem = "";
  drawProblem();
  problem = await overlay.jump(session);
  drawProblem();
}

function drawProblem() {
  $("problem").textContent = opened ? problem : "";
}

function deselect() {
  stopTyping();
  selected = null;
  render();
}

/** Characters that are invisible or reorder text could make a command look like another one. */
function revealHidden(text) {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
    (char) => `⟨U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`);
}

function drawPermission({ card, level, session, source }) {
  const decide = [
    action("允许一次", () => send(card, "allow"), "main"),
    action("拒绝", () => send(card, "deny")),
  ];
  for (const button of decide) button.disabled = true;
  setTimeout(() => { for (const button of decide) button.disabled = false; }, CLICK_GUARD);
  return [
    el("div", { textContent: `想使用 ${card.tool}` }),
    el("pre", { className: "body", textContent: revealHidden(card.detail) }),
    el("div", { className: "actions" }, ...decide, handBack(card, session, source), ...dismissal(level)),
  ];
}

function drawQuestion({ card, level, session, source }) {
  const chosen = new Map(card.questions.map(({ question }) => [question, new Set()]));
  const submit = action("提交", () => {
    const answers = {};
    for (const { question, options } of card.questions) {
      answers[question] = options.map((option) => option.label).filter((label) => chosen.get(question).has(label));
    }
    send(card, "answer", { answers });
  }, "main");
  submit.disabled = true;

  const blocks = card.questions.map(({ question, options, multiSelect }) => {
    const set = chosen.get(question);
    const buttons = options.map(({ label, description }) => {
      const button = el("button", { className: "option", onclick: () => {
        if (multiSelect) set.has(label) ? set.delete(label) : set.add(label);
        else { set.clear(); set.add(label); }
        buttons.forEach((other, i) => other.setAttribute("aria-checked", set.has(options[i].label)));
        submit.disabled = [...chosen.values()].some((labels) => !labels.size);
      } }, label, ...(description ? [el("small", { textContent: description })] : []));
      button.setAttribute("role", multiSelect ? "checkbox" : "radio");
      button.setAttribute("aria-checked", "false");
      return button;
    });
    return el("div", { className: "question" }, el("p", { textContent: multiSelect ? `${question}（可多选）` : question }), ...buttons);
  });
  return [el("div", { className: "body" }, ...blocks),
    el("div", { className: "actions" }, submit, handBack(card, session, source), ...dismissal(level))];
}

function drawReply({ card, level, session, source }) {
  const box = el("textarea", { placeholder: "回复（Enter 发送，Shift+Enter 换行）", value: drafts.get(session) ?? "" });
  const reply = () => {
    const text = box.value.trim();
    if (text) send(card, "reply", { text }).then((sent) => sent && drafts.delete(session));
  };
  box.addEventListener("pointerdown", startTyping);
  box.addEventListener("blur", stopTyping);
  box.addEventListener("input", () => drafts.set(session, box.value));
  box.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") box.blur();
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      reply();
    }
  });
  // A hook passes it on, and agents do not take what a hook says for the user's word.
  const words = "在这里回复只作为提示送达，不能代表你同意。要表示同意，请到终端里回复。";
  const held = card.holds ? "等你回复时，终端里会一直显示在忙；不回复就点「知道了」。" : "";
  const hint = card.asUser ? [] : [el("div", { className: "hint", textContent: words + held })];
  return [el("div", { className: "body", textContent: card.text || "已完成" }), box, ...hint,
    el("div", { className: "actions" }, action("发送", reply, "main"), action(`跳到${home(source)}`.trim(), () => jump(session)), ...dismissal(level, card.holds))];
}

function drawPlain({ text, level, session, source }) {
  return [el("div", { className: "body", textContent: text }),
    el("div", { className: "actions" }, action(`跳到${home(source)}`.trim(), () => jump(session)), ...dismissal(level))];
}

function action(label, onclick, className = "") {
  return el("button", { textContent: label, onclick, className });
}

/** What a session runs in, as part of a button's label. */
function home(source) {
  return { IDE: " IDE ", Copilot: " VS Code " }[source] ?? "终端";
}

function handBack(card, session, source) {
  return action(`去${home(source)}处理`, () => {
    send(card, "release");
    jump(session);
  });
}

function dismissal(level, held = false) {
  return level === "need" || held ? [action("知道了", () => overlay.dismiss(selected.session))] : [];
}

async function send(card, kind, extra = {}) {
  const answer = await overlay.answer(card.id, kind, extra);
  if (answer === true) stopTyping();
  else {
    document.querySelector(".notice")?.remove();
    $("detail").append(el("div", { className: "notice", textContent: answer || "这个请求已经失效或没有送达。可以再点一次，不行就到会话里处理。" }));
  }
  return answer === true;
}

// --- keyboard: borrowed only while the user types

function startTyping() {
  if (typing) return;
  typing = true;
  overlay.setTyping(true);
}

function stopTyping() {
  if (!typing) return;
  typing = false;
  document.activeElement?.blur();
  overlay.setTyping(false);
  if (!pointerInside) pointerAt(false);
}

// --- mouse: clicks go to whatever is underneath, except on the panel and the collapsed bar

function setInteractive(value) {
  if (interactive === value) return;
  interactive = value;
  overlay.setInteractive(value);
}

/** The tucked line only reacts to resting on it: it is easily hit on the way to a browser tab. */
function catchClicks() {
  setInteractive(pointerInside && !["tucked", "hidden"].includes(root.dataset.mode));
}

function open() {
  clearTimeout(openTimer);
  openTimer = null;
  opened = true;
  shell.classList.remove("arrive");
  render();
}

function close() {
  opened = false;
  unfolded = false;
  problem = "";
  selected = null;
  setInteractive(false);
}

function pointerAt(inside) {
  pointerInside = inside;
  catchClicks();
  if (inside) {
    clearTimeout(closeTimer);
    closeTimer = null;
    if (!opened) openTimer ??= setTimeout(open, OPEN_AFTER);
    return;
  }
  clearTimeout(openTimer);
  openTimer = null;
  if (opened) closeTimer ??= setTimeout(() => {
    closeTimer = null;
    if (typing) return;
    close();
    render();
  }, CLOSE_AFTER);
}

document.addEventListener("mousemove", (event) => pointerAt(shell.contains(event.target)));
document.addEventListener("mouseleave", () => pointerAt(false));
shell.addEventListener("click", (event) => {
  if (opened || !interactive) return;
  event.stopPropagation(); // the first click only opens
  open();
}, true);

// --- sound

let audio = null;
function chime() {
  audio ??= new AudioContext();
  const start = audio.currentTime;
  [[880, 0], [1318.5, 0.14]].forEach(([frequency, delay]) => {
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.type = "triangle";
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0.0001, start + delay);
    volume.gain.exponentialRampToValueAtTime(0.3, start + delay + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + delay + 0.4);
    tone.connect(volume).connect(audio.destination);
    tone.start(start + delay);
    tone.stop(start + delay + 0.42);
  });
}

setInterval(() => {
  if (!["open", "banner"].includes(root.dataset.mode)) return;
  for (const node of document.querySelectorAll("time")) node.textContent = elapsed(Number(node.dataset.since));
}, 1000);

overlay.onView((next) => { view = next; render(); });
overlay.onChime(chime);
