const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const TIMEOUT = 90_000; // WSL may have to start up first

const run = (file, args) => promisify(execFile)(file, args, {
  timeout: TIMEOUT, windowsHide: true, env: { ...process.env, WSL_UTF8: "1" } });

/** Adds and removes one agent's hooks by running hooks/install.py, on Windows inside the default WSL distribution. */
class Connection {
  #folder;
  #exec;
  #agent;
  #mac;

  constructor(folder, exec = run, agent = "", mac = process.platform === "darwin") {
    this.#mac = mac;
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
    const folder = this.#mac ? this.#folder : await this.#run("wslpath", "-u", this.#folder);
    return this.#run("env", "PYTHONUTF8=1", "/usr/bin/python3", `${folder}/install.py`, action, ...this.#agent);
  }

  async #run(...command) {
    try {
      const [file, args] = this.#mac ? ["/usr/bin/env", command.slice(1)] : ["wsl.exe", ["-e", ...command]];
      return (await this.#exec(file, args)).stdout.trim();
    } catch (error) {
      throw new Error(this.#mac ? explainMac(error) : explain(error));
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

function explainMac(error) {
  const output = `${error.stderr ?? ""}\n${error.stdout ?? ""}`.trim();
  if (/xcode-select|developer tools/i.test(output)) return "Mac 上还没有 Python 3。请在终端里运行 xcode-select --install，装好后再试。";
  if (error.killed) return "安装脚本没有响应，请稍后再试。";
  return output.split("\n").at(-1) || `安装脚本出错（代码 ${error.code}）`;
}

module.exports = { Connection };
