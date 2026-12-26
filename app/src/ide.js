/** The editors whose agents we know, by the `source` of their sessions. Sessions elsewhere run in a terminal. */
const IDES = {
  IDE: { name: "Antigravity IDE", exe: "antigravity ide.exe" },
  Copilot: { name: "VS Code", exe: "code.exe" },
};

const ideOf = (about) => Object.hasOwn(IDES, about?.source ?? "") ? IDES[about.source] : null;

/** The IDE window that has this folder open, by titles like "folder [WSL: ubuntu] - Antigravity IDE - file". Else any, or 0. */
function pick(windows, folder) {
  const names = ({ title }) => title.split(" - ").some((part) => part === folder || part.startsWith(`${folder} [`));
  return (windows.find((candidate) => folder && names(candidate)) ?? windows[0])?.window ?? 0;
}

module.exports = { ideOf, pick };
