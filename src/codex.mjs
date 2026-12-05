import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";

const desktopBinary = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";

// The same local Codex runtime resolves project config, disabled skills and plugin skills.
export async function codexRequest(method, params) {
  const windows = process.platform === "win32";
  const binary = windows ? "cmd.exe" : existsSync(desktopBinary) ? desktopBinary : "codex";
  const args = windows ? ["/d", "/s", "/c", "codex app-server --listen stdio://"] : ["app-server", "--listen", "stdio://"];
  const child = spawn(binary, args, { cwd: homedir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const output = createInterface({ input: child.stdout });
  let cause = "";
  let stderr = "";
  child.on("error", error => { cause = error.message; });
  child.stdin.on("error", error => { cause = error.message; });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-8192); });
  const timer = setTimeout(() => { cause = "本机 Codex 响应超时"; child.kill(); }, 20000);
  const send = message => child.stdin.write(JSON.stringify(message) + "\n");
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "project_skills_panel", version: "0.6.4" } } });
    for await (const line of output) {
      const reply = JSON.parse(line);
      if (reply.error) throw new Error(reply.error.message);
      if (reply.id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method, params });
      }
      if (reply.id === 2) return reply.result;
    }
    const lastLine = stderr.trim().split("\n").at(-1);
    try { cause ||= JSON.parse(lastLine).fields?.message || lastLine; }
    catch { cause ||= lastLine; }
    throw new Error(cause || "本机 Codex 在返回结果前关闭了连接");
  } finally {
    clearTimeout(timer);
    output.close();
    child.kill();
  }
}
