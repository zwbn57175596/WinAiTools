const test = require("node:test");
const assert = require("node:assert/strict");
const { isQuestion, lastParagraph } = require("../src/question");

const asking = [
  "做完了。\n\n你选 1、2 还是 3？",
  "Should I run the migration",
  "请确认后我再继续。",
  "选哪个方案？\n\n- A 快\n- B 稳",
  "选哪个方案？\n- A 快\n- B 稳",
  "选哪个方案？\n\n1. A 快\n2. B 稳",
  "要我现在提交吗",
  "Let me know which one you prefer.",
  "**要先跑回测还是先改参数？**",
  "选哪个？\n\n```\nnpm test\n```",
  "这份设计可以批准吗？同时也请确认，我可以初始化 git。",
  "Want me to open a PR?\n",
  "选哪个方案？\n\n- A 快\n\n- B 稳",
  "选哪个方案？\n\n- A 快\n\n  细节\n\n- B 稳",
  "预览在 https://example.com/pr/12，要合并吗？",
  "见 https://example.com/pr/12合并哪个？",
  "选哪个？\n\n| 方案 | 代价 |\n|---|---|\n| A | 低 |",
  "你先执行安装，并把当前策略贴给我。",
  "还是看不到的话，直接截图发给我。",
  "Task 6 仍在等你的 EC2 信息。",
];
const telling = [
  "已完成，测试全部通过。",
  "评审已经派出，等它完成后继续。",
  "页面在 http://localhost:1/?key=abc",
  "你问过为什么慢？原因如下。\n\n已经修好了。",
  "用法是 `a ? b : c`。",
  "见 https://example.com/?q=1，已经合并。",
  "",
  "改好了：\n\n- 修了登录\n- 加了测试",
  "好了：\n\n```js\nconst x = a ? b : c;\n```",
];

for (const text of asking) test(`asking: ${text.slice(0, 30)}`, () => assert.equal(isQuestion(text), true));
for (const text of telling) test(`telling: ${text.slice(0, 30)}`, () => assert.equal(isQuestion(text), false));

test("an unclosed code block does not count as a question", () => {
  assert.equal(isQuestion("改完了。\n\n```js\na ? b : c"), false);
});
test("lastParagraph gives plain text for display", () => {
  assert.equal(lastParagraph("好了。\n\n**要先跑 `npm test` 吗？** 见 [文档](http://x/?a=1)"), "要先跑 npm test 吗？ 见 文档");
});
test("lastParagraph keeps the question together with its options", () => {
  assert.equal(lastParagraph("前文。\n\n选哪个？\n\n- A 快\n- B 稳"), "选哪个？\nA 快\nB 稳");
});
test("lastParagraph falls back to something readable when there is only code", () => {
  assert.equal(lastParagraph("```\nnpm test\n```"), "npm test");
});
