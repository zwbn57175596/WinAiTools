// Decides whether Claude's closing words are waiting for the user. Plain rules, no model
// calls: a needless alert costs a glance, a missed one costs the user an hour.

const FENCE = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm;
const URL = /https?:\/\/[^\s)\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+/g; // Chinese text may follow without a space
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)、])\s+/;

const PHRASES = [
  /请(?:你|您)?(?:先)?(?:确认|选择|决定|告诉我|回复)/,
  /你(?:选|定|来定|决定)/,
  /告诉我|(?:发|贴|交)(?:到|给)我|等你/,
  /(?:需要|想|想要|可以|能否|是否|要不要|行|好|对).*[吗么]\s*$/m,
  /要我.*[吗么]/,
  /\bshould i\b/i,
  /\blet me know\b/i,
  /\bwould you like\b/i,
  /\bdo you want\b/i,
  /\bwant me to\b/i,
  /\bwhich one\b/i,
];

/** The last paragraph. When the text ends in a list or a table, also the paragraph that introduces it. */
function closing(text) {
  const paragraphs = text.split(/\n[ \t]*\n/).map((p) => p.replace(/^\n+|\s+$/g, "")).filter(Boolean);
  let start = paragraphs.length - 1;
  while (start > 0 && paragraphs[start].split("\n").every((line) => LIST_ITEM.test(line) || /^(?:\s{2,}|\s*\|)/.test(line))) start--;
  return paragraphs.slice(Math.max(start, 0)).join("\n").trim();
}

function isQuestion(text) {
  const prose = text.replace(FENCE, "").replace(/`[^`\n]*`/g, "").replace(URL, "");
  const end = closing(prose);
  return /[?？]/.test(end) || PHRASES.some((phrase) => phrase.test(end));
}

/** What to show on screen: the closing words without Markdown marks. */
function lastParagraph(text) {
  const end = closing(text.replace(FENCE, "")) || text.replace(/^[ \t]*(```|~~~).*$/gm, "").trim();
  return end
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .split("\n")
    .map((line) => line.replace(/^\s*#{1,6}\s+/, "").replace(LIST_ITEM, "").trim())
    .join("\n")
    .replace(/\*\*|__|`/g, "")
    .trim();
}

module.exports = { isQuestion, lastParagraph };
