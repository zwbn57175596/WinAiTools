const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const TIMEOUT = 90_000; // WSL may have to start up first

const runWsl = (file, args) => promisify(execFile)(file, args, {
  timeout: TIMEOUT, windowsHide: true, env: { ...process.env, WSL_UTF8: "1" } });

/** Adds and removes one agent's hooks by running hooks/install.py inside the default WSL distribution. */
class Connection {
  #folder;
  #exec;
  #agent;

  constructor(folder, exec = runWsl, agent = "") {
    this.#folder = folder;
    this.#exec = exec;
    this.#agent = agent ? [agent] : []; // the installer takes Claude Code for granted
  }

  /** "connected", "outdated", "absent", or "unavailable" if the agent itself is not installed */
  async status() {
    const answer = await this.#install("status");
    if (!["connected", "outdated", "absent", "unavailable"].includes(answer)) throw new Error("安装脚本的回答看不懂");
    return answer;
  }

  async connect() {
    await this.#install("install");
  }

  async disconnect() {
    await this.#install("uninstall");
  }

  async #install(action) {
    const folder = await this.#wsl("wslpath", "-u", this.#folder);
    return this.#wsl("env", "PYTHONUTF8=1", "/usr/bin/python3", `${folder}/install.py`, action, ...this.#agent);
  }

  async #wsl(...command) {
    try {
      return (await this.#exec("wsl.exe", ["-e", ...command])).stdout.trim();
    } catch (error) {
      throw new Error(explain(error));
    }
  }
}

function explain(error) {
  if (error.code === "ENOENT") return "没有找到 WSL，请先安装它。";
  if (error.killed) return "WSL 没有响应，请稍后再试。";
  const output = `${error.stderr ?? ""}\n${error.stdout ?? ""}`.trim();
  if (/python3.*No such file/.test(output)) return "WSL 里没有 Python 3，请先安装它。";
  return output.split("\n").at(-1) || `WSL 出错（代码 ${error.code}）`;
}

module.exports = { Connection };
