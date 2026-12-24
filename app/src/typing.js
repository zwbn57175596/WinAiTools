// Types a reply into the terminal of a session, so that the agent gets it from its user. What a hook passes on is
// marked as not coming from the user, and then "yes, go ahead" counts for nothing.
const AGENTS = new Set(["claude", "agy", "node"]);
const PATIENCE = 2000; // the agent draws the text a moment after it got it
const LOOK_EVERY = 100;
const RULE = /^─{4,}.*─{2,}$/;
const BELOW = 6; // lines that an agent shows under its input box
const FOLDED = /\[Pastedtext#\d+(\+\d+lines)?\]$/; // how Claude Code shows a long paste, without the blanks
const NOT_IN_FRONT = "这个会话不在它那个终端的前台，回复没有发送。";
const NOT_AT_PROMPT = "终端现在没有停在输入框，回复没有发送。请跳到终端看一下。";
const DRAFT = "终端的输入框里有没发出的字，回复没有发送。请到终端处理。";
const STUCK = "回复已经写进终端的输入框，但没有发出去，请到终端按回车。";

const pause = () => new Promise((resolve) => setTimeout(resolve, LOOK_EVERY));
const compact = (text) => text.replace(/\s/g, "");

/**
 * Resolves to why the reply was not sent, for the user to read, or "".
 * The terminal has `read()`, which resolves to the lines on its screen, and `write(keys)`; `shown(text)` tells how
 * its screen spells a text, if not as it is.
 */
async function typeInto(terminal, text, patience = PATIENCE) {
  const words = printable(text), wanted = compact(terminal.shown?.(words) ?? words);
  const box = async () => inputBox(await terminal.read());
  const waitFor = async (test) => {
    const end = Date.now() + patience;
    let seen;
    while (!test(seen = await box()) && Date.now() < end) await pause();
    return seen;
  };
  const arrived = (seen) => seen !== null && (seen === wanted || FOLDED.test(seen) && seen.replace(FOLDED, "") === "");

  const before = await box();
  if (before === null) return NOT_AT_PROMPT;
  await terminal.write(`\x1b[200~${words}\x1b[201~`); // pasted, so that no menu takes it for a choice
  // Only what stands in the input box may be sent: elsewhere Enter could choose something for the user.
  const seen = await waitFor((now) => arrived(now) || endsWithReply(now, before, wanted));
  if (!arrived(seen)) {
    if (!endsWithReply(seen, before, wanted)) return NOT_AT_PROMPT;
    await terminal.write("\x7f".repeat(FOLDED.test(seen) ? 1 : [...new Intl.Segmenter().segment(words)].length));
    return DRAFT;
  }
  await terminal.write("\r");
  return arrived(await waitFor((now) => !arrived(now))) ? STUCK : "";
}

/** Whether the reply stands behind words that the user had written before. */
const endsWithReply = (now, before, wanted) => now !== null && now !== before && now.startsWith(before)
  && (now === before + wanted || FOLDED.test(now.slice(before.length)));

/** What stands in the input box of Claude Code or agy, without blanks. null if there is none, as in a menu. */
function inputBox(screen) {
  const lines = screen.split("\n").map((line) => line.trim()).filter(Boolean);
  const bottom = lines.findLastIndex((line) => RULE.test(line));
  const top = lines.slice(0, Math.max(bottom, 0)).findLastIndex((line) => RULE.test(line));
  if (top < 0 || lines.length - 1 - bottom > BELOW || !/^[❯>]/.test(lines[top + 1])) return null;
  return compact(lines.slice(top + 1, bottom).join("")).slice(1);
}

/** Whether an agent has the keyboard of a terminal, going by what `ps -o stat=,comm=` says about it. */
function agentInFront(processes) {
  return processes.split("\n").some((line) => {
    const [, state, program] = /^\s*(\S+)\s+(.*?)\s*$/.exec(line) ?? [];
    return state?.includes("+") && AGENTS.has(program.split("/").at(-1));
  });
}

/** Without anything that a terminal would take for a key. */
const printable = (text) => text.replace(/\r\n?/g, "\n").replaceAll("\t", " ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");

/** Whether we know the input box of what runs there. Codex needs none of this: its hook delivers a reply as the user's. */
const isKnown = (about) => about?.source !== "IDE" && about?.source !== "Codex";

module.exports = { typeInto, agentInFront, isKnown, NOT_IN_FRONT };
