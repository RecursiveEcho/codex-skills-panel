import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assignSkill, importPersonalSkill, managePersonalSkill } from "../src/skills.mjs";
import { createTranslations } from "../src/translations.mjs";

const windows = { skip: process.platform !== "win32" };
async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-panel-windows-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("Windows imports, references, removes and restores skills without losing originals", windows, async t => {
  const root = await temporary(t), project = path.join(root, "项目"), source = path.join(root, "incoming");
  const roots = [path.join(root, "personal", "skills")], original = path.join(source, "SKILL.md");
  const raw = "---\nname: example\ndescription: Example skill\n---\n# Instructions\n";
  await fs.mkdir(project); await fs.mkdir(source); await fs.writeFile(original, raw);
  let state = await importPersonalSkill({ project, source }, roots);
  const find = group => state.skills.find(row => row.group === group && row.name === "example");
  const personal = find("personal");
  state = await assignSkill({ project, file: personal.file, group: "personal", action: "add" }, roots);
  const linked = find("project");
  assert.ok((await fs.lstat(path.dirname(linked.file))).isSymbolicLink());
  await fs.appendFile(personal.file, "Updated.\n");
  assert.equal(await fs.readFile(linked.file, "utf8"), raw + "Updated.\n");
  state = await assignSkill({ project, file: linked.file, group: "project", action: "remove" }, roots);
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
});

test("Windows runs its local translation worker with UTF-8", windows, async t => {
  const root = await temporary(t), script = path.join(root, "worker.py");
  execFileSync("python", ["-m", "venv", path.join(root, "venv")]);
  await fs.writeFile(script, 'import json,sys\nfor line in sys.stdin:\n print(json.dumps({"values":["中文："+s for s in json.loads(line)]},ensure_ascii=False),flush=True)\n');
  const service = createTranslations({ dataDir: root, script });
  t.after(() => service.close());
  assert.deepEqual(await service.request(["Read notes"]), ["中文：Read notes"]);
});
