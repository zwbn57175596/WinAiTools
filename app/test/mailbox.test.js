const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Mailbox } = require("../src/mailbox");

const SEC = 1000;
function setup(t, prepare) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "overlay-"));
  t.after(() => {
    for (const dir of ["events", "requests", "answers"]) fs.chmodSync(path.join(root, dir), 0o755);
    fs.rmSync(root, { recursive: true, force: true });
  });
  prepare?.(root);
  const seen = { events: [], requests: [], drops: [] };
  const box = new Mailbox(root, {
    onEvent: (e) => seen.events.push(e), onRequest: (r) => seen.requests.push(r), onDrop: (id) => seen.drops.push(id) });
  const put = (name, data) => fs.writeFileSync(path.join(root, name), typeof data === "string" ? data : JSON.stringify(data));
  const ls = (dir) => fs.readdirSync(path.join(root, dir)).sort();
  return { root, box, seen, put, ls };
}
const request = (id = "permission-s1-0000aaaa") => ({ v: 1, id, type: "permission", session: "s1" });

test("events arrive in file-name order and are removed", (t) => {
  const { box, seen, put, ls } = setup(t);
  put("events/2-b.json", { n: 2 }); put("events/1-a.json", { n: 1 }); put("events/3.tmp", "{");
  box.poll(0);
  assert.deepEqual(seen.events, [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(ls("events"), ["3.tmp"]);
});

test("a broken event is skipped, then removed after ten seconds", (t) => {
  const { box, seen, put, ls } = setup(t);
  put("events/1.json", "{oops"); put("events/2.json", { n: 2 }); put("events/3.json", "null");
  box.poll(0);
  assert.deepEqual(seen.events, [{ n: 2 }]);
  box.poll(9 * SEC);
  assert.deepEqual(ls("events"), ["1.json", "3.json"]);
  box.poll(10 * SEC);
  assert.deepEqual(ls("events"), []);
});

test("a request is announced once", (t) => {
  const { box, seen, put } = setup(t);
  put("requests/permission-s1-0000aaaa.json", request());
  box.poll(0); box.poll(1);
  assert.deepEqual(seen.requests, [request()]);
});

test("a request whose id does not match its file name is ignored", (t) => {
  const { box, seen, put } = setup(t);
  put("requests/permission-s1-0000aaaa.json", request("../../evil"));
  box.poll(0);
  assert.deepEqual(seen.requests, []);
});

test("a request that stops refreshing is dropped and removed, whatever its timestamp says", (t) => {
  const { box, seen, put, ls, root } = setup(t);
  const name = "requests/permission-s1-0000aaaa.json";
  put(name, request());
  const beat = (seconds) => fs.utimesSync(path.join(root, name), seconds, seconds);
  beat(1); box.poll(0);
  beat(2); box.poll(8 * SEC);
  box.poll(17 * SEC);
  assert.deepEqual(seen.drops, []);
  box.poll(18 * SEC);
  assert.deepEqual([seen.drops, ls("requests")], [["permission-s1-0000aaaa"], []]);
});

test("a request that disappears is dropped once", (t) => {
  const { box, seen, put, root } = setup(t);
  put("requests/permission-s1-0000aaaa.json", request());
  box.poll(0);
  fs.rmSync(path.join(root, "requests/permission-s1-0000aaaa.json"));
  box.poll(1); box.poll(2);
  assert.deepEqual(seen.drops, ["permission-s1-0000aaaa"]);
});

test("events are delivered before drops, so a new prompt is seen before its old wait ends", (t) => {
  const order = [];
  const { root, put } = setup(t);
  const box = new Mailbox(root, { onEvent: () => order.push("event"), onRequest: () => {}, onDrop: () => order.push("drop") });
  put("requests/reply-s1-0000aaaa.json", request("reply-s1-0000aaaa"));
  box.poll(0);
  fs.rmSync(path.join(root, "requests/reply-s1-0000aaaa.json"));
  put("events/1.json", { n: 1 });
  box.poll(1);
  assert.deepEqual(order, ["event", "drop"]);
});

test("a new wait that replaces an old one in the same poll is announced last", (t) => {
  const order = [];
  const { root, put } = setup(t);
  const box = new Mailbox(root, { onEvent: () => {}, onRequest: (r) => order.push(`+${r.id}`), onDrop: (id) => order.push(`-${id}`) });
  put("requests/reply-s1-0000aaaa.json", request("reply-s1-0000aaaa"));
  box.poll(0);
  fs.rmSync(path.join(root, "requests/reply-s1-0000aaaa.json"));
  put("requests/reply-s1-0000bbbb.json", request("reply-s1-0000bbbb"));
  box.poll(1);
  assert.deepEqual(order, ["+reply-s1-0000aaaa", "-reply-s1-0000aaaa", "+reply-s1-0000bbbb"]);
});

test("an event that cannot be deleted is delivered only once", (t) => {
  const { box, seen, put, root } = setup(t);
  put("events/1.json", { n: 1 });
  fs.chmodSync(path.join(root, "events"), 0o555);
  for (let i = 0; i < 5; i++) box.poll(i * 10 * SEC);
  assert.deepEqual(seen.events, [{ n: 1 }]);
});

test("a stale request that cannot be deleted does not come back", (t) => {
  const { box, seen, put, root } = setup(t);
  put("requests/permission-s1-0000aaaa.json", request());
  fs.chmodSync(path.join(root, "requests"), 0o555);
  for (let i = 0; i < 5; i++) box.poll(i * 10 * SEC);
  assert.deepEqual([seen.requests.length, seen.drops.length], [1, 1]);
});

test("an answer that could not be written can be tried again", (t) => {
  const { box, put, root, ls } = setup(t);
  put("requests/permission-s1-0000aaaa.json", request());
  box.poll(0);
  fs.chmodSync(path.join(root, "answers"), 0o555);
  assert.equal(box.answer("permission-s1-0000aaaa", "allow"), false);
  fs.chmodSync(path.join(root, "answers"), 0o755);
  assert.equal(box.answer("permission-s1-0000aaaa", "allow"), true);
  assert.deepEqual(ls("answers"), ["permission-s1-0000aaaa.json"]);
});

test("answer writes one complete file", (t) => {
  const { box, put, ls, root } = setup(t);
  put("requests/permission-s1-0000aaaa.json", request());
  box.poll(0);
  assert.equal(box.answer("permission-s1-0000aaaa", "reply", { text: "好" }), true);
  assert.deepEqual(ls("answers"), ["permission-s1-0000aaaa.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "answers/permission-s1-0000aaaa.json"), "utf8")),
    { v: 1, id: "permission-s1-0000aaaa", action: "reply", text: "好" });
});

test("a request can be answered only once, and only while it exists", (t) => {
  const { box, put, ls, root } = setup(t);
  assert.equal(box.answer("permission-s1-0000aaaa", "allow"), false);
  put("requests/permission-s1-0000aaaa.json", request());
  put("requests/permission-s1-0000bbbb.json", request("permission-s1-0000bbbb"));
  box.poll(0);
  assert.equal(box.answer("permission-s1-0000aaaa", "deny"), true);
  assert.equal(box.answer("permission-s1-0000aaaa", "allow"), false);
  fs.rmSync(path.join(root, "requests/permission-s1-0000bbbb.json"));
  assert.equal(box.answer("permission-s1-0000bbbb", "allow"), false);
  assert.deepEqual(ls("answers"), ["permission-s1-0000aaaa.json"]);
});

test("starting creates the folders and clears old answers", (t) => {
  const { ls } = setup(t, (root) => {
    fs.mkdirSync(path.join(root, "answers"));
    fs.writeFileSync(path.join(root, "answers/old.json"), "{}");
  });
  assert.deepEqual([ls("answers"), ls("events"), ls("requests")], [[], [], []]);
});

test("beat marks the overlay as running and close takes it back", (t) => {
  const { box, ls } = setup(t);
  box.beat();
  assert.ok(ls(".").includes("app.json"));
  box.close();
  assert.deepEqual(ls("."), ["answers", "events", "requests"]);
  box.close();
});

for (const [action, behavior] of [["allow", { behavior: "allow" }], ["deny", { behavior: "deny", message: "用户在会话浮窗里拒绝了这次操作" }]])
  test(`the real hook gets "${action}"`, async (t) => {
    const { root, seen, box } = setup(t);
    box.beat();
    const hook = spawn("/usr/bin/python3", [path.join(__dirname, "../../hooks/overlay_hook.py"), "permission"],
      { env: { ...process.env, HOME: path.join(root, "home"), WINAITOOLS_OVERLAY_DIR: root, CLAUDE_CODE_ENTRYPOINT: "cli" } });
    let out = "";
    hook.stdout.on("data", (chunk) => (out += chunk));
    hook.stdin.end(JSON.stringify({ session_id: "s1", cwd: "/w/proj", hook_event_name: "PermissionRequest",
      tool_name: "Bash", tool_input: { command: "touch 文件" } }));
    const timer = setInterval(() => {
      box.poll(Date.now());
      if (seen.requests.length) box.answer(seen.requests[0].id, action);
    }, 10);
    const code = await new Promise((resolve) => hook.on("close", resolve));
    clearInterval(timer);
    assert.equal(seen.requests[0].detail, "touch 文件");
    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(out), { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: behavior } });
  });
