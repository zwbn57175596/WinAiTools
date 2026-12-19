// Decides whether Claude's closing words are waiting for the user. Plain rules, no model
// calls: a needless alert costs a glance, a missed one costs the user an hour.

const FENCE = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)、])\s+/;

const PHRASES = [
  /请(?:你|您)?(?:先)?(?:确认|选择|决定|告诉我|回复)/,
  /你(?:选|定|来定|决定)/,
  /告诉我|(?:发|贴|给)(?:到|给)?我[^们]?|等你/,
  /(?:需要|想|想要|可以|能否|是否|要不要|行|好|对).*[吗么]\s*$/m,
  /要我.*[吗么]/,
  /\bshould i\b/i,
  /\blet me know\b/i,
  /\bwould you like\b/i,
  /\bdo you want\b/i,
  /\bwant me to\b/i,
  /\bwhich one\b/i,
];

/** The last paragraph, plus the one before it when the last is only a list of options. */
function closing(text) {
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const last = paragraphs.at(-1) ?? "";
  const onlyList = last !== "" && last.split("\n").every((line) => LIST_ITEM.test(line) || /^\s{2,}/.test(line));
  return onlyList && paragraphs.length > 1 ? `${paragraphs.at(-2)}\n${last}` : last;
}

function isQuestion(text) {
  const prose = text.replace(FENCE, "").replace(/`[^`\n]*`/g, "").replace(/https?:\/\/[^\s)）]+/g, "");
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
