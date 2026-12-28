const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const PAGE = pathToFileURL(path.join(__dirname, "../renderer/index.html")).href;
let browser, page, errors;

before(async () => { browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] }); });
after(() => browser.close());
beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 440, height: 600 } });
  errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    window.calls = [];
    window.accept = true;
    const log = (name) => (...args) => { window.calls.push([name, ...args]); return Promise.resolve(window.accept); };
    window.overlay = {
      onView: (cb) => (window.push = cb), onChime: (cb) => (window.chime = cb),
      answer: log("answer"), dismiss: log("dismiss"),
      jump: (...args) => { window.calls.push(["jump", ...args]); return Promise.resolve(window.jumpResult ?? ""); },
      setInteractive: log("setInteractive"), setTyping: log("setTyping"),
    };
  });
  await page.goto(PAGE);
});
afterEach(async () => { assert.deepEqual(errors, []); await page.close(); });

const row = (extra = {}) => ({ session: "s1", project: "proj", label: "proj", level: "need", text: "要提交吗？", since: Date.now() - 42_000, card: null, ...extra });
const view = (...rows) => {
  const waiting = rows.filter((r) => r.level === "need");
  return { pill: rows.map((r) => r.level), rows, needs: [],
    banner: waiting[0] ? { session: waiting[0].session, project: waiting[0].label, text: waiting[0].text, since: waiting[0].since, more: waiting.length - 1 } : null };
};
const permission = (detail = "rm a", id = "permission-s1-1") => ({ id, type: "permission", tool: "Bash", detail, questions: [], text: "" });
const reply = (text = "要提交吗？") => ({ id: "reply-s1-1", type: "reply", tool: "", detail: "", questions: [], text });
const question = { id: "question-s1-1", type: "question", tool: "", detail: "", text: "", questions: [
  { question: "选哪个？", header: "单选", multiSelect: false, options: [{ label: "A", description: "快" }, { label: "B" }] },
  { question: "要哪些？", header: "多选", multiSelect: true, options: [{ label: "X" }, { label: "Y" }, { label: "Z" }] }] };

const push = (v) => page.evaluate((data) => window.push(data), v);
const calls = (name) => page.evaluate((n) => window.calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
const mode = () => page.evaluate(() => document.documentElement.dataset.mode);
const button = (name) => page.getByRole("button", { name, exact: true });
const until = async (check, want) => {
  const end = Date.now() + 2000;
  let got;
  do { got = await check(); if (JSON.stringify(got) === JSON.stringify(want)) return; await page.waitForTimeout(20); } while (Date.now() < end);
  assert.deepEqual(got, want);
};
async function open() {
  await until(() => page.evaluate(() => document.getAnimations().length), 0); // it is still dropping in
  await page.mouse.move(220, 10);
  await until(mode, "open");
}
async function openCard(card, extra) {
  await push(view(row({ card, ...extra })));
  await open();
  await page.getByRole("button", { name: /proj/ }).click();
}

test("nothing is shown without sessions", async () => {
  await push(view());
  assert.equal(await mode(), "hidden");
  assert.equal(await page.locator("#shell").isVisible(), false);
});

test("idle shows only dots and nothing moves", async () => {
  await push(view(row({ level: "busy" }), row({ session: "s2", level: "done" })));
  assert.equal(await mode(), "pill");
  assert.equal(await page.locator("#pill i").count(), 2);
  const box = await page.locator("#shell").boundingBox();
  assert.ok(box.width <= 160 && box.height <= 26, JSON.stringify(box));
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
});

test("twenty sessions still fit in the pill", async () => {
  await push(view(...Array.from({ length: 20 }, (_, i) => row({ session: `s${i}`, level: "busy" }))));
  assert.ok((await page.locator("#shell").boundingBox()).width <= 160);
  assert.match(await page.locator("#pill").innerText(), /\+\d+/);
});

test("an alert shows who, what, how long and how many more", async () => {
  await push(view(row(), row({ session: "s2", label: "two" })));
  assert.equal(await mode(), "banner");
  const text = await page.locator("#banner").innerText();
  for (const part of ["proj", "要提交吗？", "0:42", "还有 1 个"]) assert.ok(text.includes(part), `${part} in ${text}`);
});

test("the alert animation ends by itself", async () => {
  await push(view(row()));
  await until(() => page.evaluate(() => document.getAnimations().length), 0);
});

test("reduced motion means no movement at all", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await push(view(row()));
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
});

test("passing over it quickly does not open it", async () => {
  await push(view(row()));
  await until(() => page.evaluate(() => document.getAnimations().length), 0); // it is still dropping in
  await page.mouse.move(220, 10);
  await page.waitForTimeout(150);
  await page.mouse.move(220, 500);
  await page.waitForTimeout(400);
  assert.equal(await mode(), "banner");
  assert.deepEqual(await calls("setInteractive"), [[true], [false]]); // a click on the way would have opened it
});

for (const [name, level] of [["pill", "busy"], ["banner", "need"]]) test(`a click on the ${name} opens it at once, instead of reaching what is underneath`, async () => {
  await push(view(row({ level, card: level === "need" ? permission() : null })));
  await until(() => page.evaluate(() => document.getAnimations().length), 0);
  assert.equal(await mode(), name);
  await page.mouse.move(220, 10);
  assert.deepEqual([await mode(), await calls("setInteractive")], [name, [[true]]]); // long before it opens by itself
  await page.mouse.click(220, 10);
  assert.equal(await mode(), "open");
  assert.equal(await page.locator("#detail .actions").count(), 0); // that click did nothing else
  await page.mouse.move(220, 590);
  await until(mode, name);
  await until(() => calls("setInteractive"), [[true], [false]]);
});

test("a tucked line lets clicks through, because it is easily hit on the way to a tab", async () => {
  await push({ ...view(row({ level: "busy" })), autoHide: true });
  assert.equal(await mode(), "tucked");
  await page.mouse.move(220, 1);
  await page.mouse.click(220, 1);
  assert.equal(await mode(), "tucked");
  assert.deepEqual(await calls("setInteractive"), []);
  await until(mode, "open");
});

test("hovering opens the list, leaving closes it and lets clicks through again", async () => {
  await push(view(row(), row({ session: "s2", label: "two", level: "busy", text: "Run tests" })));
  await open();
  assert.deepEqual(await calls("setInteractive"), [[true]]);
  assert.match(await page.locator("#list").innerText(), /proj[\s\S]*two[\s\S]*Run tests/);
  await page.mouse.move(220, 590);
  await until(() => calls("setInteractive"), [[true], [false]]);
  await until(mode, "banner");
});

test("a click survives an update between press and release", async () => {
  await push(view(row({ card: permission() })));
  await open();
  await page.getByRole("button", { name: /proj/ }).hover();
  await page.mouse.down();
  await push(view(row({ card: permission() }), row({ session: "s2", label: "new" })));
  await page.mouse.up();
  assert.equal(await page.locator("#detail pre").count(), 1);
});

test("a row that stays opens what the session needs now", async () => {
  await push(view(row({ level: "busy", text: "old" })));
  await open();
  await push(view(row({ card: permission("rm new") })));
  await page.getByRole("button", { name: /proj/ }).click();
  assert.equal(await page.locator("#detail pre").textContent(), "rm new");
});

test("permission: the full command is shown as plain text and can be allowed", async () => {
  const detail = "<img src=x onerror=alert(1)>\nrm b";
  await openCard(permission(detail));
  assert.equal(await page.locator("#detail pre").textContent(), detail);
  assert.equal(await page.locator("img").count(), 0);
  await button("允许一次").click();
  assert.deepEqual(await calls("answer"), [["permission-s1-1", "allow", {}]]);
});

test("permission: buttons ignore clicks for the first half second", async () => {
  await openCard(permission());
  assert.equal(await button("允许一次").isDisabled(), true);
  await button("拒绝").click();
  assert.deepEqual(await calls("answer"), [["permission-s1-1", "deny", {}]]);
});

test("permission: the guard applies again when the next card takes its place", async () => {
  await openCard(permission());
  await until(() => button("允许一次").isEnabled(), true);
  await push(view(row({ card: permission("rm -rf b", "permission-s1-2") })));
  assert.equal(await button("允许一次").count(), 0);
  await page.getByRole("button", { name: /proj/ }).click();
  assert.equal(await page.locator("#detail pre").textContent(), "rm -rf b");
  assert.equal(await button("允许一次").isDisabled(), true);
});

test("going to the terminal releases the request and jumps", async () => {
  await openCard(permission());
  await button("去终端处理").click();
  assert.deepEqual([await calls("answer"), await calls("jump")], [[["permission-s1-1", "release", {}]], [["s1"]]]);
});

test("a huge one-line command keeps the panel in place and can be scrolled to its end", async () => {
  await openCard(permission("x".repeat(5000) + "END"));
  const box = await page.locator("#shell").boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 440 && box.y + box.height <= 600, JSON.stringify(box));
  const reach = await page.locator("#detail pre").evaluate((pre) => {
    pre.scrollTop = pre.scrollHeight;
    const range = document.createRange();
    range.setStart(pre.firstChild, 5000); range.setEnd(pre.firstChild, 5003);
    const end = range.getBoundingClientRect(), frame = pre.getBoundingClientRect();
    return end.bottom <= frame.bottom + 1 && end.right <= frame.right + 1;
  });
  assert.equal(reach, true);
  assert.equal(await button("允许一次").isVisible(), true);
});

test("questions: submit only when every question has an answer", async () => {
  await openCard(question);
  assert.equal(await button("提交").isDisabled(), true);
  await page.getByRole("radio", { name: /A/ }).click();
  await page.getByRole("radio", { name: /B/ }).click();
  assert.equal(await button("提交").isDisabled(), true);
  for (const name of ["Z", "X", "Y"]) await page.getByRole("checkbox", { name }).click();
  await page.getByRole("checkbox", { name: "Y" }).click();
  await button("提交").click();
  assert.deepEqual(await calls("answer"), [["question-s1-1", "answer", { answers: { "选哪个？": ["B"], "要哪些？": ["X", "Z"] } }]]);
});

test("many long questions stay inside the window with the buttons reachable", async () => {
  const many = { ...question, questions: Array.from({ length: 4 }, (_, i) => ({ question: `问题 ${i}`, options:
    Array.from({ length: 4 }, (_, j) => ({ label: `选项 ${j}`, description: "很长的说明".repeat(12) })) })) };
  await openCard(many);
  const box = await button("提交").boundingBox();
  assert.ok(box.y + box.height <= 600, JSON.stringify(box));
});

test("reply: Enter sends, Shift+Enter breaks the line", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  assert.deepEqual(await calls("setTyping"), [[true]]);
  await page.keyboard.type("好");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("继续");
  await page.keyboard.press("Enter");
  assert.deepEqual(await calls("answer"), [["reply-s1-1", "reply", { text: "好\n继续" }]]);
  await until(() => calls("setTyping"), [[true], [false]]);
});

test("reply: Enter while choosing Chinese characters does not send", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  await page.keyboard.type("ni");
  await page.getByRole("textbox").evaluate((box) =>
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })));
  assert.deepEqual(await calls("answer"), []);
});

test("reply: says so where it cannot stand for the user's consent", async () => {
  await openCard({ ...reply(), asUser: true });
  assert.equal(await page.locator(".hint").count(), 0);
  await push(view());
  await openCard({ ...reply(), asUser: false });
  await until(() => page.locator(".hint").count(), 1);
  assert.match(await page.locator(".hint").textContent(), /不能代表你同意/);
});

test("reply: a reason for not sending is shown, and the words stay", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  await page.keyboard.type("yes");
  await page.evaluate(() => { window.accept = false; });
  await page.keyboard.press("Enter");
  await until(() => page.locator(".notice").count(), 1);
  await page.evaluate(() => { window.accept = "终端里有字"; });
  await button("发送").click();
  await until(() => page.locator(".notice").textContent(), "终端里有字");
  assert.equal(await page.locator(".notice").count(), 1);
  assert.equal(await page.getByRole("textbox").inputValue(), "yes");
});

test("reply: nothing is sent for blank text", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  await page.keyboard.type("   ");
  await page.keyboard.press("Enter");
  assert.deepEqual(await calls("answer"), []);
});

test("reply: Escape gives the keyboard back and keeps the draft", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  await page.keyboard.type("草稿");
  await page.keyboard.press("Escape");
  assert.deepEqual(await calls("setTyping"), [[true], [false]]);
  assert.equal(await page.getByRole("textbox").inputValue(), "草稿");
});

test("typing survives updates and leaving with the mouse", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  await page.keyboard.type("写到一半");
  await push(view(row({ session: "s0", label: "new", card: permission("rm z", "permission-s0-1") }), row({ card: reply() })));
  await page.mouse.move(220, 590);
  await page.waitForTimeout(600);
  assert.equal(await mode(), "open");
  await page.keyboard.type("了");
  assert.equal(await page.getByRole("textbox").inputValue(), "写到一半了");
});

test("the panel closes after a reply when the mouse is already elsewhere", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  await page.keyboard.type("好");
  await page.mouse.move(220, 590);
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await push(view(row({ level: "busy", text: "x" })));
  await until(mode, "pill");
});

test("an open alert without a card follows the session", async () => {
  await openCard(null, { text: "旧的问题" });
  await push(view(row({ text: "新的问题" })));
  assert.equal(await page.getByText("旧的问题").count(), 0);
});

test("permission: characters that could disguise a command are made visible", async () => {
  await openCard(permission("rm \u202Egpj.x\u200B"));
  assert.equal(await page.locator("#detail pre").textContent(), "rm ⟨U+202E⟩gpj.x⟨U+200B⟩");
});

test("when the card is gone the list comes back and the keyboard is released", async () => {
  await openCard(reply());
  await page.getByRole("textbox").click();
  await push(view(row({ level: "busy", text: "x" })));
  assert.equal(await page.getByRole("textbox").count(), 0);
  assert.equal(await page.locator("#list").isVisible(), true);
  assert.deepEqual(await calls("setTyping"), [[true], [false]]);
});

test("an answer nobody waits for any more is reported", async () => {
  await openCard(permission());
  await page.evaluate(() => (window.accept = false));
  await button("允许一次").click();
  await page.getByText("这个请求已经失效").waitFor({ timeout: 1000 });
});

test("an alert without a card offers the terminal and dismissing", async () => {
  await openCard(null, { text: "计划写好了，等你确认" });
  await button("跳到终端").click();
  await button("知道了").click();
  assert.deepEqual([await calls("jump"), await calls("dismiss")], [[["s1"]], [["s1"]]]);
});

test("a finished session can be answered but has nothing to dismiss", async () => {
  await openCard(reply("全部通过。"), { level: "done", text: "全部通过。" });
  assert.equal(await page.getByRole("textbox").isVisible(), true);
  assert.equal(await button("知道了").count(), 0);
});

test("a session that is held up by its reply box says so and can be let go", async () => {
  await openCard({ ...reply("全部通过。"), asUser: false, holds: true }, { level: "done", text: "全部通过。" });
  assert.match(await page.locator(".hint").textContent(), /知道了/);
  await button("知道了").click();
  assert.deepEqual(await calls("dismiss"), [["s1"]]);
});

test("the chime plays without errors", async () => {
  await page.evaluate(() => window.chime());
  await page.waitForTimeout(50);
});

// --- auto-hide

const hiding = (...rows) => ({ ...view(...rows), autoHide: true });
const busy = (extra) => row({ level: "busy", text: "Run tests", ...extra });
const animations = () => page.evaluate(() => document.getAnimations().length);

test("auto-hide leaves a thin line, however many sessions there are", async () => {
  for (const count of [1, 20]) {
    await push(hiding(...Array.from({ length: count }, (_, i) => busy({ session: `s${i}` }))));
    assert.equal(await mode(), "tucked");
    await until(animations, 0);
    const box = await page.locator("#shell").boundingBox();
    assert.ok(box.y === 0 && box.width <= 160 && box.height > 0 && box.height <= 4, JSON.stringify(box));
    assert.ok((await page.locator("#pill i").first().boundingBox()).height >= 2);
  }
});

test("auto-hide: resting on the line opens the list, leaving tucks it away again", async () => {
  await push(hiding(busy()));
  await page.mouse.move(220, 1);
  await until(mode, "open");
  assert.equal(await page.locator("#list").isVisible(), true);
  await page.mouse.move(220, 590);
  await until(mode, "tucked");
  assert.deepEqual(await calls("setInteractive"), [[true], [false]]);
  await until(animations, 0);
  assert.ok((await page.locator("#shell").boundingBox()).height <= 4);
});

test("auto-hide: passing over the line does nothing", async () => {
  await push(hiding(busy()));
  await page.mouse.move(220, 1);
  await page.waitForTimeout(150);
  await page.mouse.move(220, 60);
  await page.waitForTimeout(400);
  assert.equal(await mode(), "tucked");
  assert.deepEqual(await calls("setInteractive"), []);
});

test("auto-hide never hides an alert, not even one that arrives while tucking away", async () => {
  await push(hiding(row()));
  assert.equal(await mode(), "banner");
  const height = await page.evaluate(([idle, alert]) => {
    window.push(idle);
    const tucked = document.documentElement.dataset.mode;
    const moving = document.getAnimations().length;
    window.push(alert);
    return [tucked, moving > 0, document.getElementById("panel").offsetHeight >= 34];
  }, [hiding(busy()), hiding(row({ text: "还有一个问题？" }))]);
  assert.deepEqual(height, ["tucked", true, true]);
  assert.equal(await mode(), "banner");
  await push(hiding(busy()));
  assert.equal(await mode(), "tucked");
});

test("auto-hide: the panel stays while the user types", async () => {
  await push(hiding(row({ level: "done", card: reply() })));
  await page.mouse.move(220, 1);
  await until(mode, "open");
  await page.getByRole("button", { name: /proj/ }).click();
  await page.getByRole("textbox").click();
  await page.mouse.move(220, 590);
  await page.waitForTimeout(600);
  assert.equal(await mode(), "open");
});

test("auto-hide: reduced motion means no sliding", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    window.moved = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) { window.moved++; return animate.apply(this, args); };
  });
  await push(hiding(busy()));
  await page.mouse.move(220, 1);
  await until(mode, "open");
  await page.mouse.move(220, 590);
  await until(mode, "tucked");
  assert.deepEqual([await page.evaluate(() => window.moved), await animations()], [0, 0]);
});

test("auto-hide: no sessions means no line, and switching it off brings the pill back", async () => {
  await push(hiding(busy()));
  await push(view(busy()));
  assert.equal(await mode(), "pill");
  await push(hiding());
  assert.equal(await page.locator("#shell").isVisible(), false);
});

test("a session in the list can be jumped to without opening it", async () => {
  await push(view(row({ card: permission() }), row({ session: "s2", label: "other", level: "done" })));
  await open();
  await page.locator('[data-session="s2"]').getByRole("button", { name: "跳转", exact: true }).click();
  assert.deepEqual([await calls("jump"), await calls("answer")], [[["s2"]], []]);
  assert.equal(await page.locator("#detail").isVisible(), false);
  assert.equal(await page.locator("#problem").isVisible(), false);
});

test("jumping from the list to a session that waits decides nothing", async () => {
  await push(view(row({ card: permission() })));
  await open();
  await button("跳转").click();
  assert.deepEqual([await calls("jump"), await calls("answer"), await calls("dismiss")], [[["s1"]], [], []]);
});

test("an update between pressing and releasing does not lose the jump", async () => {
  await push(view(row({ level: "busy", text: "a" })));
  await open();
  await button("跳转").hover();
  await page.mouse.down();
  await push(view(row({ level: "busy", text: "b" })));
  await page.mouse.up();
  assert.deepEqual(await calls("jump"), [["s1"]]);
});

test("a jump that fails says why, until the next one", async () => {
  await push(view(row({ level: "done" })));
  await open();
  await page.evaluate(() => (window.jumpResult = "没有找到标签页"));
  await button("跳转").click();
  await page.locator("#problem", { hasText: "没有找到标签页" }).waitFor({ timeout: 1000 });
  await page.evaluate(() => (window.jumpResult = ""));
  await button("跳转").click();
  await page.locator("#problem").waitFor({ state: "hidden", timeout: 1000 });
});

test("a jump that fails from the details says why there too", async () => {
  await openCard(null, { text: "等你确认" });
  await page.evaluate(() => (window.jumpResult = "没有找到标签页"));
  await button("跳到终端").click();
  await page.locator("#problem", { hasText: "没有找到标签页" }).waitFor({ timeout: 1000 });
});

test("a session of another agent carries its name, also in the detail view", async () => {
  await push(view(row({ source: "agy", card: reply() }), row({ session: "s2", label: "other", level: "done", source: "" })));
  await open();
  assert.deepEqual(await page.locator("#list .tag").allTextContents(), ["agy"]);
  await page.getByRole("button", { name: /proj/ }).click();
  assert.deepEqual(await page.locator("#detail .tag").allTextContents(), ["agy"]);
});

test("a long project name does not push the agent's name out", async () => {
  await push(view(row({ label: "a-very-long-project-name-that-does-not-fit", source: "agy" })));
  await open();
  const tag = await page.locator("#list .tag").boundingBox();
  const what = await page.locator("#list .what").boundingBox();
  assert.ok(tag.width > 15 && tag.x + tag.width <= what.x, JSON.stringify([tag, what]));
});

test("a Copilot session names VS Code on its button", async () => {
  await push(view(row({ source: "Copilot", text: "等你批准：git push" })));
  await open();
  await page.locator("#list .open").click();
  await button("跳到 VS Code").click();
  assert.deepEqual(await calls("jump"), [["s1"]]);
});

test("an IDE conversation names the IDE on its buttons", async () => {
  await openCard(question, { source: "IDE" });
  assert.equal(await button("去 IDE 处理").count(), 1);
  await push(view(row({ source: "IDE", text: "在等你处理" })));
  await page.locator("#list .open").click();
  await button("跳到 IDE").click();
  assert.deepEqual(await calls("jump"), [["s1"]]);
});

const idle = (session, extra = {}) => row({ session, label: session, level: "done", text: "好了。", idle: true, ...extra });
const folded = (...rows) => ({ ...view(...rows), pill: rows.filter((r) => !r.idle).map((r) => r.level) });
const labels = () => page.locator("#list .row .name").allInnerTexts();

test("idle sessions share one line that opens on a click and folds again with the panel", async () => {
  await push(folded(idle("a"), row({ level: "busy" }), idle("b")));
  assert.equal(await page.locator("#pill i").count(), 1);
  await open();
  assert.deepEqual(await labels(), ["proj"]);
  await page.getByRole("button", { name: /空闲 2 个/ }).click();
  assert.deepEqual(await labels(), ["proj", "a", "b"]);
  await page.locator(".row", { hasText: "b" }).getByRole("button", { name: "跳转" }).click();
  assert.deepEqual(await calls("jump"), [["b"]]);
  await page.mouse.move(220, 590);
  await until(mode, "pill");
  await open();
  assert.deepEqual(await labels(), ["proj"]);
});

test("with idle sessions only there is still something to point at", async () => {
  await push(folded(idle("a"), idle("b")));
  assert.equal(await mode(), "pill");
  assert.deepEqual(await page.locator("#pill i").evaluateAll((all) => all.map((node) => node.className)), ["idle"]);
});

test("a session with an unsent reply is not folded away", async () => {
  await push(folded(idle("a", { idle: false, card: reply("好了。") })));
  await open();
  await page.getByRole("button", { name: /^a/ }).click();
  await page.locator("textarea").fill("写了一半");
  await page.getByRole("button", { name: "‹ 列表" }).click();
  await push(folded(idle("a", { card: reply("好了。") }), idle("b")));
  assert.deepEqual(await labels(), ["a"]);
  assert.equal(await page.getByRole("button", { name: /空闲 1 个/ }).count(), 1);
});
