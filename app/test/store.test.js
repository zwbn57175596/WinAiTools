const test = require("node:test");
const assert = require("node:assert/strict");
const { Store } = require("../src/store");

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
const ev = (kind, extra = {}) => ({ v: 1, kind, session: "s1", cwd: "/w/proj", title: "", agent: "", text: "", ...extra });
const stop = (text, extra = {}) => ev("stop", { text, background: false, ...extra });
const perm = (id = "permission-s1-1", extra = {}) => ({
  v: 1, id, type: "permission", session: "s1", cwd: "/w/proj", tool: "Bash", detail: "rm a\nrm b", digest: "d1", ...extra });
const ask = (id = "question-s1-1") => ({
  v: 1, id, type: "question", session: "s1", cwd: "/w/proj", questions: [{ question: "选哪个？", options: [{ label: "A" }] }] });
const reply = (session = "s1") => ({ v: 1, id: `reply-${session}-1`, type: "reply", session, cwd: "/w/proj" });
const only = (store, now) => { const rows = store.view(now).rows; assert.equal(rows.length, 1); return rows[0]; };

test("a closing question needs the user and shows the question", () => {
  const s = new Store();
  s.event(ev("prompt"), 0);
  s.event(stop("做完了。\n\n要提交吗？"), 5 * SEC);
  const row = only(s, 6 * SEC);
  assert.deepEqual([row.level, row.text, row.since, row.project], ["need", "要提交吗？", 5 * SEC, "proj"]);
});

test("a plain finish is done", () => {
  const s = new Store();
  s.event(stop("全部通过。"), 0);
  assert.deepEqual([only(s, 1).level, only(s, 1).text], ["done", "全部通过。"]);
  assert.equal(s.view(1).banner, null);
});

test("stopping with background work is still busy, unless it asks", () => {
  const s = new Store();
  s.event(stop("等结果。", { background: true }), 0);
  assert.equal(only(s, 1).level, "busy");
  s.event(stop("先用 A 吗？", { background: true }), 2);
  assert.equal(only(s, 3).level, "need");
});

for (const [kind, extra, text] of [
  ["failure", { text: "Rate limited" }, "接口报错：Rate limited"],
  ["attention", { text: "需要登录", reason: "elicitation_dialog" }, "需要登录"],
]) test(`${kind} needs the user`, () => {
  const s = new Store();
  s.event(ev(kind, extra), 0);
  assert.deepEqual([only(s, 1).level, only(s, 1).text], ["need", text]);
});

test("permission and question requests need the user", () => {
  const s = new Store();
  s.request(perm(), 0);
  let row = only(s, 1);
  assert.deepEqual([row.level, row.text, row.card.type, row.card.detail], ["need", "Bash：rm a", "permission", "rm a\nrm b"]);
  s.answered(perm().id, "allow", 2);
  assert.deepEqual([only(s, 3).level, only(s, 3).card], ["busy", null]);
  s.request(ask(), 4);
  row = only(s, 5);
  assert.deepEqual([row.level, row.text, row.card.questions.length], ["need", "选哪个？", 1]);
});

test("a reply request only adds an input box", () => {
  const s = new Store();
  s.event(stop("第一段。\n\n全部通过。\n第二行。"), 0);
  s.request(reply(), 1);
  const row = only(s, 2);
  assert.deepEqual([row.level, row.card.type, row.card.text, row.text], ["done", "reply", "全部通过。\n第二行。", "全部通过。 第二行。"]);
});

for (const kind of ["prompt", "tool"]) test(`${kind} ends the alert`, () => {
  const s = new Store();
  s.event(stop("继续吗？"), 0);
  s.event(ev(kind, { text: kind === "tool" ? "Run tests" : "" }), 1);
  assert.equal(only(s, 2).level, "busy");
  if (kind === "tool") assert.equal(only(s, 2).text, "Run tests");
});

test("a tool event does not remove a pending permission", () => {
  const s = new Store();
  s.request(perm(), 0);
  s.event(ev("tool", { text: "别的" }), 1);
  assert.equal(only(s, 2).level, "need");
});

test("subagent activity keeps the alert", () => {
  const s = new Store();
  s.event(stop("继续吗？"), 0);
  s.event(ev("tool", { text: "x", agent: "a1" }), 1);
  s.event(ev("settled", { digest: "zz", agent: "a1" }), 1);
  assert.deepEqual([only(s, 2).level, only(s, 2).text], ["need", "继续吗？"]);
});

test("settled removes only the matching permission", () => {
  const s = new Store();
  s.request(perm("permission-s1-1"), 0);
  s.request(perm("permission-s1-2", { digest: "d2" }), 1);
  s.event(ev("settled", { digest: "d1", agent: "a1" }), 2);
  assert.equal(only(s, 3).card.id, "permission-s1-2");
  s.event(ev("settled", { digest: "d2" }), 4);
  assert.deepEqual([only(s, 5).level, only(s, 5).card], ["busy", null]);
});

test("interrupting in the terminal clears everything", () => {
  const s = new Store();
  s.request(perm(), 0);
  s.event(ev("interrupted"), 1);
  assert.deepEqual([only(s, 2).level, only(s, 2).text, only(s, 2).card], ["done", "已中断", null]);
});

test("when the hook gives up, the terminal still waits, so the alert stays without a card", () => {
  for (const request of [perm(), ask()]) {
    const s = new Store();
    s.request(request, 0);
    const [before] = s.view(1).needs;
    s.dropRequest(request.id, 1);
    assert.deepEqual([only(s, 2).level, only(s, 2).card, s.view(2).needs], ["need", null, [before]]);
    s.event(ev("tool", { text: "next" }), 3);
    assert.equal(only(s, 4).level, "busy");
  }
});

test("a prompt the session gave itself does not remove a subagent's pending approval", () => {
  const s = new Store();
  s.request(perm("permission-s1-1", { agent: "b" }), 0);
  s.event(ev("prompt"), 1);
  assert.deepEqual([only(s, 2).level, only(s, 2).card.id], ["need", "permission-s1-1"]);
});

test("a subagent approval handled in the terminal ends its alert", () => {
  const s = new Store();
  s.request(perm("permission-s1-1", { agent: "a1" }), 0);
  s.answered("permission-s1-1", "release", 1);
  s.event(ev("settled", { digest: "other", agent: "a2" }), 2);
  assert.equal(only(s, 3).level, "need");
  s.event(ev("settled", { digest: "d1", agent: "a1" }), 4);
  assert.notEqual(only(s, 5).level, "need");
});

test("a denied subagent approval ends once that subagent moves on", () => {
  const s = new Store();
  s.request(perm("permission-s1-1", { agent: "a1" }), 0);
  s.answered("permission-s1-1", "release", 1);
  s.event(ev("tool", { agent: "a1", text: "x" }), 2);
  assert.notEqual(only(s, 3).level, "need");
});

test("answering for a subagent leaves the main session's question and reply box alone", () => {
  const s = new Store();
  s.event(stop("继续吗？"), 0);
  s.request(reply(), 1);
  s.request(perm("permission-s1-1", { agent: "a1" }), 2);
  s.answered("permission-s1-1", "allow", 3);
  assert.deepEqual([only(s, 4).level, only(s, 4).text, only(s, 4).card.type], ["need", "继续吗？", "reply"]);
});

test("stopping clears the main session's decisions even if their digest never matched", () => {
  const s = new Store();
  s.request(perm(), 0);
  s.event(stop("好了。"), 1);
  assert.deepEqual([only(s, 2).level, only(s, 2).card], ["done", null]);
});

test("a new wait replacing the old one keeps the session", () => {
  const s = new Store();
  s.event(stop("发布吗？"), 0);
  s.request(reply(), 1);
  s.request({ ...reply(), id: "reply-s1-2" }, 2);
  s.dropRequest("reply-s1-1", 2);
  assert.equal(only(s, 10 * MIN).card.id, "reply-s1-2");
});

test("several cards are shown one at a time in order of arrival", () => {
  const s = new Store();
  s.request(perm("permission-s1-1"), 0);
  s.request(perm("permission-s1-2"), 1);
  assert.equal(only(s, 2).card.id, "permission-s1-1");
  s.answered("permission-s1-1", "deny", 3);
  assert.deepEqual([only(s, 4).card.id, only(s, 4).level], ["permission-s1-2", "need"]);
});

test("releasing to the terminal keeps the alert without a card or a new chime key", () => {
  const s = new Store();
  s.request(ask(), 0);
  const [before] = s.view(1).needs;
  s.answered(ask().id, "release", 2);
  const row = only(s, 3);
  assert.deepEqual([row.level, row.text, row.card, row.since], ["need", "选哪个？", null, 0]);
  assert.deepEqual(s.view(3).needs, [before]);
  s.event(ev("settled", { digest: "x" }), 4);
  assert.equal(only(s, 5).level, "busy");
});

test("dismiss silences this reason but not the next one", () => {
  const s = new Store();
  s.event(stop("继续吗？"), 0);
  const first = s.view(1).needs[0].key;
  s.dismiss("s1", 2);
  assert.deepEqual([only(s, 3).level, s.view(3).needs], ["done", []]);
  s.event(stop("继续吗？"), 4);
  assert.equal(only(s, 5).level, "need");
  assert.notEqual(s.view(5).needs[0].key, first);
});

test("a dismissed permission can still be answered", () => {
  const s = new Store();
  s.request(perm(), 0);
  s.dismiss("s1", 1);
  assert.deepEqual([only(s, 2).level, only(s, 2).card.id], ["done", "permission-s1-1"]);
});

test("the permission notification is not counted twice, in either order", () => {
  const note = ev("attention", { text: "Claude needs your permission", reason: "permission_prompt" });
  const a = new Store(); a.request(perm(), 0); a.event(note, 1);
  const b = new Store(); b.event(note, 0); b.request(perm(), 1);
  for (const s of [a, b]) {
    assert.equal(s.view(2).needs.length, 1);
    s.answered(perm().id, "allow", 3);
    assert.equal(only(s, 4).level, "busy");
  }
});

const elsewhere = (extra = {}) => ev("attention", { text: "到终端批准：rm $X/a", reason: "permission_prompt", digest: "d1", ...extra });

test("an approval that only the terminal can give stays until that call is over", () => {
  const s = new Store();
  s.event(elsewhere(), 0);
  const [{ key }] = s.view(1).needs;
  s.event(ev("tool", { text: "rm $X/a" }), 100); // the report of the same call may come later than the alert
  s.event(ev("settled", { digest: "another" }), 5000);
  s.event(ev("attention", { text: "Claude needs your permission", reason: "permission_prompt" }), 6000);
  assert.deepEqual([only(s, 6001).level, only(s, 6001).text, s.view(6001).needs[0].key], ["need", "到终端批准：rm $X/a", key]);
  s.event(ev("settled", { digest: "d1" }), 7000);
  assert.equal(only(s, 7001).level, "busy");
});

test("an approval refused in the terminal is over when the agent goes on", () => {
  for (const [event, level] of [[ev("tool", { text: "x" }), "busy"], [ev("prompt"), "busy"], [ev("stop", { text: "好。" }), "done"], [ev("interrupted"), "done"]]) {
    const s = new Store();
    s.event(elsewhere(), 0);
    s.event(event, 3000);
    assert.equal(only(s, 3001).level, level);
  }
});

test("an approval for a subagent is over with the subagent's call, whatever the main session does", () => {
  const s = new Store();
  s.event(elsewhere({ agent: "a1" }), 0);
  for (const kind of ["tool", "prompt", "stop"]) s.event(ev(kind, { text: "好。", background: true }), 3000);
  s.event(ev("tool", { text: "x", agent: "a2" }), 3000);
  assert.equal(only(s, 3001).level, "need");
  s.event(ev("settled", { digest: "d1", agent: "a1" }), 4000);
  assert.equal(only(s, 4001).level, "busy");
});

test("any event creates a session and end removes it", () => {
  const s = new Store();
  s.event(ev("tool", { text: "x" }), 0);
  assert.equal(only(s, 1).level, "busy");
  s.event(ev("end"), 2);
  assert.deepEqual(s.view(3), { pill: [], banner: null, rows: [], needs: [] });
  s.event(ev("end", { session: "never-seen" }), 4);
  assert.equal(s.view(5).rows.length, 0);
});

test("a start in the middle of work (compaction) changes nothing", () => {
  const s = new Store();
  s.event(ev("tool", { text: "x" }), 0);
  s.event(ev("start"), 1);
  assert.deepEqual([only(s, 2).level, only(s, 2).text], ["busy", "x"]);
});

test("silent busy sessions go stale after 30 minutes and vanish after 24 hours", () => {
  const s = new Store();
  s.event(ev("tool", { text: "x" }), 0);
  assert.equal(only(s, 30 * MIN - 1).level, "busy");
  assert.equal(only(s, 30 * MIN).level, "stale");
  assert.equal(s.view(24 * HOUR).rows.length, 0);
});

test("subagent activity keeps a busy session from going stale", () => {
  const s = new Store();
  s.event(ev("tool", { text: "x" }), 0);
  s.event(ev("tool", { agent: "a1" }), 20 * MIN);
  assert.equal(only(s, 40 * MIN).level, "busy");
});

test("an idle session whose hook vanished is removed after a minute", () => {
  const s = new Store();
  s.event(stop("继续吗？"), 0);
  s.request(reply(), 1);
  s.dropRequest(reply().id, 10 * SEC);
  assert.equal(s.view(69 * SEC).rows.length, 1);
  assert.equal(s.view(70 * SEC).rows.length, 0);
});

test("a session that resumes work is not removed when its old wait ends", () => {
  for (const order of ["drop first", "event first"]) {
    const s = new Store();
    s.event(stop("好了。"), 0);
    s.request(reply(), 1);
    if (order === "drop first") { s.dropRequest(reply().id, 2); s.event(ev("prompt"), 3); }
    else { s.event(ev("prompt"), 2); s.dropRequest(reply().id, 3); }
    assert.equal(s.view(10 * MIN).rows.length, 1, order);
  }
});

test("replying makes the session busy and keeps it", () => {
  const s = new Store();
  s.event(stop("继续吗？"), 0);
  s.request(reply(), 1);
  s.answered(reply().id, "reply", 2);
  s.dropRequest(reply().id, 3);
  assert.equal(only(s, 5 * MIN).level, "busy");
});

test("banner shows the longest wait and counts the rest; waiting rows come first", () => {
  const s = new Store();
  s.event(ev("tool", { session: "busy", text: "x", cwd: "/w/b" }), 0);
  s.event(stop("二？", { session: "s2", cwd: "/w/two" }), 2);
  s.event(stop("一？", { session: "s1", cwd: "/w/one" }), 1);
  const v = s.view(10);
  assert.deepEqual(v.banner, { session: "s1", project: "one", text: "一？", since: 1, more: 1 });
  assert.deepEqual(v.rows.map((r) => r.session), ["s1", "s2", "busy"]);
  assert.deepEqual(v.pill, ["busy", "need", "need"]);
});

test("labels tell sessions of the same project apart", () => {
  const s = new Store();
  s.event(ev("start", { session: "abcd1234" }), 0);
  assert.equal(only(s, 1).label, "proj");
  s.event(ev("start", { session: "ef567890", title: "修登录" }), 1);
  assert.deepEqual(s.view(2).rows.map((r) => r.label), ["proj · abcd", "proj · 修登录"]);
});

test("same folder name in different places also needs telling apart", () => {
  const s = new Store();
  s.event(ev("start", { session: "aaaa1", cwd: "/x/app" }), 0);
  s.event(ev("start", { session: "bbbb2", cwd: "/y/app" }), 0);
  assert.deepEqual(s.view(1).rows.map((r) => r.label), ["app · aaaa", "app · bbbb"]);
});

test("the project name does not follow later directory changes", () => {
  const s = new Store();
  s.event(ev("start"), 0);
  s.event(ev("tool", { cwd: "/w/proj/app", text: "x" }), 1);
  assert.equal(only(s, 2).project, "proj");
});

test("messy input does not break the view", () => {
  const s = new Store();
  s.event({ kind: "stop", session: "s1" }, 0);
  s.event({ kind: "???", session: "s2" }, 0);
  s.event({}, 0);
  s.request({ id: "permission-s1-9", type: "permission", session: "s1" }, 0);
  s.request({ id: "question-s1-9", type: "question", session: "s1" }, 0);
  assert.equal(s.view(1).rows.length, 1);
});

test("the latest message says which terminal a session is in", () => {
  const s = new Store();
  assert.equal(s.about("s1")?.tty ?? null, null);
  s.event(ev("start", { tty: 0 }), 0);
  assert.equal(s.about("s1")?.tty ?? null, 0);
  s.request({ ...reply(), tty: 3 }, 1); // resumed in another tab
  assert.equal(s.about("s1")?.tty ?? null, 3);
  s.event(ev("prompt", { tty: null }), 2); // resumed outside Windows Terminal
  assert.equal(s.about("s1")?.tty ?? null, null);
  for (const bad of [undefined, "4", -1, 1.5]) {
    s.event(ev("prompt", { tty: 5 }), 3);
    s.event(ev("prompt", { tty: bad }), 4);
    assert.equal(s.about("s1")?.tty ?? null, null);
  }
});

const agy = (kind, extra = {}) => ev(kind, { source: "agy", ...extra });

test("a row says which agent it belongs to", () => {
  const s = new Store();
  s.event(agy("start"), 0);
  s.event(ev("start", { session: "s2" }), 0);
  assert.deepEqual(s.view(1).rows.map((row) => row.source), ["agy", ""]);
});

test("an approval prompt that was dealt with leaves an idle session as it was", () => {
  const s = new Store();
  s.event(agy("stop", { text: "做完了。", background: true }), 0);
  s.event(agy("attention", { text: "在等你批准", reason: "permission_prompt" }), 1);
  assert.equal(only(s, 2).level, "need");
  s.event(agy("cleared", { background: true }), 3);
  assert.deepEqual([only(s, 4).level, only(s, 4).text], ["busy", "后台任务还在跑"]);
  s.event(agy("attention", { text: "在等你批准", reason: "permission_prompt" }), 5);
  s.event(agy("cleared", { background: false }), 6);
  assert.equal(only(s, 7).level, "done");
});

test("clearing an approval prompt keeps other alerts and cards that still wait", () => {
  const s = new Store();
  s.event(agy("stop", { text: "要提交吗？" }), 0);
  s.event(agy("cleared"), 1);
  assert.deepEqual([only(s, 2).level, only(s, 2).text], ["need", "要提交吗？"]);
  s.request(perm("permission-s1-1", { agent: "a1" }), 3);
  s.request(perm("permission-s1-2", { agent: "a2" }), 4);
  s.dropRequest("permission-s1-1", 5);
  s.event(agy("cleared"), 6);
  assert.equal(only(s, 7).card.id, "permission-s1-2");
  assert.equal(s.view(7).needs[0].key, "permission-s1-2");
});

test("an agy session stays listed after its reply hook ends, because its end is always reported", () => {
  for (const [source, rows] of [["agy", 1], ["", 0]]) {
    const s = new Store();
    s.event(stop("做完了。", { source }), 0);
    s.request({ ...reply(), source }, 1);
    s.dropRequest(reply().id, 2);
    assert.equal(s.view(5 * MIN).rows.length, rows, source);
  }
});

test("a kept reply box outlives its hook, until the session goes on or stops again", () => {
  const kept = () => {
    const s = new Store();
    s.request({ ...reply(), source: "agy" }, 0); // the overlay may read it before the stop event
    s.keep(reply().id);
    s.event(agy("stop", { text: "做完了。" }), 1);
    s.answered(reply().id, "release", 2);
    s.dropRequest(reply().id, 3);
    assert.equal(only(s, 4).card.id, reply().id);
    assert.deepEqual([s.keeps(reply().id), s.replyTo(reply().id)], [true, "s1"]);
    return s;
  };
  for (const kind of ["prompt", "interrupted"]) {
    const s = kept();
    s.event(agy(kind), 5);
    assert.deepEqual([only(s, 6).card, s.keeps(reply().id), s.replyTo(reply().id)], [null, false, undefined], kind);
  }
  const s = kept();
  s.request({ ...reply(), id: "reply-s1-2", source: "agy" }, 5);
  assert.equal(only(s, 6).card.id, "reply-s1-2");
  assert.equal(s.replyTo(reply().id), undefined);
});

test("dismissing names the reply hooks that hold up their session, and never a decision", () => {
  const s = new Store();
  s.event(agy("stop", { text: "要提交吗？" }), 0);
  s.request({ ...reply(), source: "agy" }, 1);
  s.request(perm("permission-s1-9", { source: "agy", agent: "sub" }), 1);
  assert.deepEqual(s.dismiss("s1", 2), [reply().id]);
  assert.equal(only(s, 3).card.id, "permission-s1-9");
  assert.deepEqual(s.dismiss("s1", 4), []);
  assert.deepEqual(s.dismiss("nobody", 4), []);
});

const ide = (kind, extra = {}) => ev(kind, { source: "IDE", tty: null, ...extra });

test("an IDE conversation that is done leaves after 30 quiet minutes, one that needs the user or works does not", () => {
  const s = new Store();
  s.event(ide("stop", { session: "done", text: "做完了。" }), 0);
  s.event(ide("stop", { session: "asks", text: "要提交吗？" }), 0);
  s.event(ide("prompt", { session: "works" }), 0);
  s.event(agy("stop", { session: "terminal", text: "做完了。" }), 0);
  const listed = (now) => s.view(now).rows.map((r) => r.session).sort();
  assert.deepEqual(listed(30 * MIN - 1), ["asks", "done", "terminal", "works"]);
  assert.deepEqual(listed(30 * MIN), ["asks", "terminal", "works"]);
  s.dismiss("asks", 40 * MIN);
  assert.deepEqual(listed(41 * MIN), ["asks", "terminal", "works"]); // time to change one's mind
  assert.deepEqual(listed(70 * MIN), ["terminal", "works"]);
  s.event(ide("prompt", { session: "done" }), 80 * MIN);
  assert.deepEqual(listed(80 * MIN), ["done", "terminal", "works"]);
});

test("dismissing a question names the hook only where that brings the question back", () => {
  const ask = (source) => ({ v: 1, id: `question-${source}`, type: "question", session: source, cwd: "/w/p", source, blocking: true, questions: [] });
  const s = new Store();
  for (const source of ["Copilot", "agy", "IDE"]) s.request(ask(source), 0);
  assert.deepEqual(["Copilot", "agy", "IDE"].map((session) => s.dismiss(session, 1)), [["question-Copilot"], [], []]);
});

test("a Copilot session leaves like one of the IDE", () => {
  const s = new Store();
  s.event(ide("stop", { source: "Copilot", text: "做完了。" }), 0);
  assert.equal(s.view(30 * MIN - 1).rows.length, 1);
  assert.equal(s.view(30 * MIN).rows.length, 0);
});

test("where a session runs is known, also for its alerts", () => {
  const s = new Store();
  s.event(ide("stop", { text: "要提交吗？" }), 0);
  assert.deepEqual(s.about("s1"), { source: "IDE", tty: null, app: "", cwd: "/w/proj", folder: "proj" });
  assert.deepEqual(s.view(1).needs.map((need) => need.session), ["s1"]);
  assert.equal(s.about("gone"), null);
});

test("the end of every turn is a finish, until the session goes on", () => {
  const s = new Store();
  s.event(ev("prompt"), 0);
  assert.deepEqual(s.finishes(), []);
  s.event(stop("全部通过。"), 1);
  const [first] = s.finishes();
  assert.ok(first);
  s.dismiss("s1", 2);
  assert.deepEqual(s.finishes(), [first]);
  s.event(ev("prompt"), 3);
  assert.deepEqual(s.finishes(), []);
  s.event(stop("要提交吗？"), 4);
  assert.equal(s.finishes().length, 1);
  assert.notEqual(s.finishes()[0], first);
});

test("neither background work nor an interrupt is a finish", () => {
  const s = new Store();
  s.event(stop("等结果。", { background: true }), 0);
  assert.deepEqual(s.finishes(), []);
  s.event(ev("interrupted"), 1);
  assert.deepEqual(s.finishes(), []);
});

const alive = (extra = {}) => ev("alive", { tty: 3, ...extra });

test("a watched session stays for as long as it is alive, whatever happens to its hook", () => {
  const s = new Store();
  s.event(stop("好了。"), 0);
  s.request(reply(), 1);
  s.dropRequest(reply().id, 12 * HOUR);
  s.event(alive(), 12 * HOUR);
  assert.equal(s.view(12 * HOUR + 2 * MIN).rows.length, 1);
  s.event(alive(), 30 * HOUR);
  assert.equal(s.view(30 * HOUR + MIN).rows.length, 1);
});

test("a watched session goes when nothing is heard of it for 5 minutes, not counting sleep", () => {
  const s = new Store();
  s.event(ev("tool", { text: "x" }), 0, 0);
  s.event(alive(), 0, 0);
  assert.equal(s.view(9 * HOUR, 5 * MIN - 1).rows.length, 1); // slept in between
  assert.equal(s.view(9 * HOUR, 5 * MIN).rows.length, 0);
});

test("being alive changes nothing else about a session", () => {
  const s = new Store();
  s.event(ev("tool", { text: "x" }), 0);
  s.event(alive(), 29 * MIN);
  assert.deepEqual([only(s, 30 * MIN).level, only(s, 30 * MIN).text], ["stale", "x"]);
  s.request(perm(), 31 * MIN);
  s.event(alive(), 32 * MIN);
  assert.deepEqual([only(s, 32 * MIN).level, only(s, 32 * MIN).card.type], ["need", "permission"]);
});

test("a session that the overlay does not know comes back when it is alive", () => {
  const s = new Store();
  s.event(alive({ title: "t" }), 0);
  assert.deepEqual([only(s, 1).level, only(s, 1).text, only(s, 1).project, s.about("s1").tty], ["done", "空闲", "proj", 3]);
});

test("a finished session is idle after 30 minutes and has no dot of its own", () => {
  const s = new Store();
  s.event(stop("好了。"), 0);
  s.event(ev("tool", { session: "s2", text: "x" }), 0);
  const idle = (now) => s.view(now).rows.map((row) => row.idle);
  assert.deepEqual([idle(30 * MIN - 1), s.view(30 * MIN - 1).pill], [[false, false], ["done", "busy"]]);
  assert.deepEqual([s.view(30 * MIN).rows.find((row) => row.session === "s1").idle, s.view(30 * MIN).pill], [true, ["stale"]]);
  s.event(ev("prompt"), 31 * MIN);
  assert.equal(s.view(31 * MIN).rows.find((row) => row.session === "s1").idle, false);
});

test("a session that waits for the user is never idle", () => {
  const s = new Store();
  s.event(stop("要提交吗？"), 0);
  assert.equal(only(s, 2 * HOUR).idle, false);
  s.dismiss("s1", 2 * HOUR);
  assert.equal(only(s, 3 * HOUR).idle, true);
});
