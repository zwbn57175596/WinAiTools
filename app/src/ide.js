/** The IDE window that has this folder open, by titles like "folder [WSL: ubuntu] - Antigravity IDE - file". Else any, or 0. */
function pick(windows, folder) {
  const names = ({ title }) => title.split(" - ").some((part) => part === folder || part.startsWith(`${folder} [`));
  return (windows.find((candidate) => folder && names(candidate)) ?? windows[0])?.window ?? 0;
}

module.exports = { pick };
