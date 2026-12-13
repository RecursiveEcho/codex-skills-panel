import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createRemoteImporter } from "../src/remote-import.mjs";
import { assignSkill, importPersonalSkill, managePersonalSkill } from "../src/skills.mjs";
import { createTranslations } from "../src/translations.mjs";

const windows = { skip: process.platform !== "win32" };
async function temporary(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skills-panel-windows-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("Windows can open the installed plugin entry", { skip: process.platform !== "win32" || process.env.SKILLS_PANEL_INSTALLED_TEST !== "1" }, async () => {
  const cache = path.join(process.env.CODEX_HOME, "plugins", "cache", "local-skills-panel", "skills-panel");
  const [version] = await fs.readdir(cache);
  const server = path.join(cache, version, "dist", "server.cjs");
  assert.deepEqual(await fs.readFile(server), await fs.readFile("plugins/skills-panel/dist/server.cjs"));
  const client = new Client({ name: "windows-installed-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env }, stderr: "pipe" }));
  try {
    const { tools } = await client.listTools();
    const entry = tools.find(tool => tool.name === "open_skills_panel");
    assert.deepEqual(entry._meta["openai/ui"].entrypoints, [{ type: "thread" }]);
    const { contents } = await client.readResource({ uri: entry._meta.ui.resourceUri });
    const tabs = contents[0].text.match(/<nav\b[^>]*>[\s\S]*?<\/nav>/)[0];
    assert.match(tabs, /主 Agent/);
    assert.match(tabs, /当前工作区/);
  } finally { await client.close(); }
});

test("Windows imports, copies, removes and restores skills without losing originals", windows, async t => {
  const root = await temporary(t), project = path.join(root, "项目"), source = path.join(root, "incoming");
  const roots = [path.join(root, "personal", "skills")], original = path.join(source, "SKILL.md");
  const raw = "---\nname: example\ndescription: Example skill\n---\n# Instructions\n";
  await fs.mkdir(project); await fs.mkdir(source); await fs.writeFile(original, raw);
  let state = await importPersonalSkill({ project, source }, roots);
  const find = group => state.skills.find(row => row.group === group && row.name === "example");
  const personal = find("personal");
  const add = { project, file: personal.file, group: "personal", action: "add" };
  state = await assignSkill(add, roots);
  await assert.rejects(assignSkill(add, roots), /同名/);
  const copy = find("project");
  assert.ok((await fs.lstat(path.dirname(copy.file))).isDirectory());
  await fs.appendFile(personal.file, "Updated.\n");
  assert.equal(await fs.readFile(copy.file, "utf8"), raw);
  state = await assignSkill({ project, file: copy.file, group: "project", action: "remove" }, roots);
  assert.equal(await fs.readFile(personal.file, "utf8"), raw + "Updated.\n");
  assert.equal(find("project"), undefined);
  state = await managePersonalSkill({ project, file: personal.file, group: "personal", action: "trash" }, roots);
  const removed = find("trash");
  await fs.mkdir(path.dirname(personal.file)); await fs.writeFile(personal.file, "occupied");
  await assert.rejects(managePersonalSkill({ project, file: removed.file, group: "trash", action: "restore" }, roots), /同名/);
  assert.equal(await fs.readFile(personal.file, "utf8"), "occupied");
  await fs.rm(path.dirname(personal.file), { recursive: true });
  await managePersonalSkill({ project, file: removed.file, group: "trash", action: "restore" }, roots);
  assert.equal(await fs.readFile(personal.file, "utf8"), raw + "Updated.\n");
  assert.equal(await fs.readFile(original, "utf8"), raw);
  const local = path.join(project, ".agents", "skills", "local");
  const parked = path.join(project, ".agents", "disabled-skills", "local");
  await fs.mkdir(local); await fs.writeFile(path.join(local, "SKILL.md"), raw.replace("example", "local"));
  await fs.mkdir(parked, { recursive: true }); await fs.writeFile(path.join(parked, "SKILL.md"), "occupied");
  const selection = { project, file: path.join(local, "SKILL.md"), group: "project", action: "remove" };
  await assert.rejects(assignSkill(selection, roots), /同名/);
  assert.equal(await fs.readFile(selection.file, "utf8"), raw.replace("example", "local"));
  assert.equal(await fs.readFile(path.join(parked, "SKILL.md"), "utf8"), "occupied");
  await fs.rm(parked, { recursive: true });
  state = await assignSkill(selection, roots);
  const saved = state.skills.find(row => row.group === "parked" && row.name === "local");
  await assignSkill({ project, file: saved.file, group: "parked", action: "add" }, roots);
  assert.equal(await fs.readFile(selection.file, "utf8"), raw.replace("example", "local"));
  const second = path.join(root, "second"); await fs.mkdir(second);
  await fs.writeFile(path.join(second, "SKILL.md"), raw.replace("example", "second"));
  const results = await Promise.allSettled([importPersonalSkill({project,source:second},roots),importPersonalSkill({project,source:second},roots)]);
  assert.deepEqual(results.map(result => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(await fs.readFile(path.join(roots[0], "second", "SKILL.md"), "utf8"), raw.replace("example", "second"));
});

test("Windows imports a skill from a ZIP link", windows, async t => {
  const root = await temporary(t), zip = path.join(root, "skill.zip");
  execFileSync("python", ["-c", "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('skill/SKILL.md','example'); z.close()", zip]);
  const originalFetch = globalThis.fetch, bytes = await fs.readFile(zip);
  globalThis.fetch = async url => ({ ok: true, url: String(url), body: Readable.from([bytes]) });
  const importer = createRemoteImporter(path.resolve("src/skill_archive.py"));
  t.after(async () => { globalThis.fetch = originalFetch; await importer.close(); });
  const content = await importer.use({ source: "https://example.test/skill.zip" }, folder => fs.readFile(path.join(folder, "SKILL.md"), "utf8"));
  assert.equal(content, "example");
});

test("Windows runs its local translation worker with UTF-8", windows, async t => {
  const root = await temporary(t), script = path.join(root, "worker.py");
  execFileSync("python", ["-m", "venv", path.join(root, "venv")]);
  await fs.writeFile(script, 'import json,sys\nfor line in sys.stdin:\n print(json.dumps({"values":["中文："+s for s in json.loads(line)]},ensure_ascii=False),flush=True)\n');
  const service = createTranslations({ dataDir: root, script });
  try { assert.deepEqual(await service.request(["Read notes"]), ["中文：Read notes"]); }
  finally { service.close(); }
});
