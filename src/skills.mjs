import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import { codexRequest } from "./codex.mjs";

const runFile = promisify(execFile);
const home = os.homedir();
const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
export const personalRoots = [path.join(codexHome, "skills"), path.join(home, ".agents", "skills")];
// Older releases stored deletion receipts next to the directory the user removed.
const previousTrashRoots = [".claude",".cursor",".gemini"].map(app=>path.join(home,app,"skills"));
const receiptRoots = roots => roots===personalRoots ? [...roots,...previousTrashRoots] : roots;
const projectSkills = project => path.join(project, ".agents", "skills");
const parkedSkills = project => path.join(project, ".agents", "disabled-skills");
const trashFolder = root => path.join(path.dirname(root), ".skills-panel-trash");
const slugOf = row => path.basename(path.dirname(row.file));
const folderPicker = ["darwin", "win32"].includes(process.platform);

async function optionalStat(file, follow = true) {
  try { return follow ? await fs.stat(file) : await fs.lstat(file); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; throw error; }
}

export async function directory(value) {
  const input = value === "~" ? home : value.startsWith("~/") ? path.join(home, value.slice(2)) : value;
  if (!path.isAbsolute(input)) throw new Error("请输入文件夹的绝对路径。");
  if (!(await optionalStat(input))?.isDirectory()) throw new Error("找不到文件夹：" + input);
  return fs.realpath(input);
}

export function splitDocument(raw) {
  const match = raw.match(/^\uFEFF?---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*(?:\r?\n|$)/m);
  if (!match || match.index !== 0) return { meta: {}, body: raw };
  return { meta: parseYaml(match[1]) || {}, body: raw.slice(match[0].length) };
}

function authorOf(meta) {
  const author = meta.author || meta.metadata?.author;
  return typeof author === "string" ? author.trim() : undefined;
}

export function purposeContext(description, body) {
  if(!description || description.length>130 || !/[a-zA-Z]/.test(description))return "";
  const prose=body.slice(0,6000).replace(/^(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm,"");
  return prose.split("\n").map(s=>s.trim()).filter(s=>s && !s.startsWith("<!--")).join("\n").slice(0,700);
}

export async function defaultLibrary() {
  const folder = path.join(home, ".all-skill", "skills");
  return (await optionalStat(folder))?.isDirectory() ? folder : "";
}

async function folderRows(folder, group, warnings) {
  if (!(await optionalStat(folder))?.isDirectory()) return [];
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const rows = await Promise.all(entries.filter(item => !item.name.startsWith(".") && (item.isDirectory() || item.isSymbolicLink())).map(async item => {
    const dir = path.join(folder, item.name);
    const file = path.join(dir, "SKILL.md");
    const linked = item.isSymbolicLink();
    const exists = (await optionalStat(file))?.isFile();
    if (!exists && !(linked && ["project", "parked", "personal"].includes(group))) return null;
    let meta = {}, body="";
    try { if (exists) ({meta,body}=splitDocument(await fs.readFile(file, "utf8"))); }
    catch (error) { warnings.push(file + " · " + error.message); }
    const source = linked ? path.resolve(folder, await fs.readlink(dir)) : dir;
    return { file, name: String(meta.name || item.name), manifestName:String(meta.name || item.name), description: String(meta.description || ""), purposeContext:purposeContext(meta.description,body), group, enabled: null,
      author:authorOf(meta), linked, missing: !exists, source, realFile: exists ? await fs.realpath(file) : null, realDir: exists ? await fs.realpath(dir) : null };
  }));
  return rows.filter(Boolean);
}

async function trashRows(root) {
  const folder = trashFolder(root);
  if (!(await optionalStat(folder))?.isDirectory()) return [];
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const rows = await Promise.all(entries.filter(item => item.isDirectory() && item.name.startsWith("skill-")).map(async item => {
    const slot = path.join(folder, item.name);
    const receipt = path.join(slot, "origin.json");
    if (!(await optionalStat(receipt))?.isFile()) return null;
    const saved = JSON.parse(await fs.readFile(receipt, "utf8"));
    const { relative, name, description, linked } = saved;
    if (saved.kind === "manifest") {
      if (!path.isAbsolute(saved.origin) || path.basename(saved.origin) !== "SKILL.md") return null;
      const file=path.join(slot,"payload","SKILL.md");
      return await optionalStat(file,false) ? {file,group:"trash",kind:"manifest",origin:saved.origin,name,description,root} : null;
    }
    const origin = path.resolve(root, relative);
    if (!managedRoot(origin, [root])) return null;
    const payload = path.join(slot, "payload", path.basename(origin));
    if (!(await optionalStat(payload, false))) return null;
    return { file: path.join(payload, "SKILL.md"), group: "trash", name, description, origin, linked, root };
  }));
  return rows.filter(Boolean);
}

function managedRoot(dir, roots) {
  return roots.find(root => {
    const rel = path.relative(root, dir);
    return rel && !path.isAbsolute(rel) && rel.split(path.sep).every(part => part && !part.startsWith("."));
  });
}

export async function scan(projectPath, libraryPath = "", roots = personalRoots) {
  const project = projectPath ? await directory(projectPath) : "";
  const library = libraryPath ? await directory(libraryPath) : "";
  const warnings = [];
  const activeFolder = project && projectSkills(project);
  const canAssign = Boolean(project) && !roots.includes(activeFolder);
  const [result, local, parked, libraryRows, personalGroups, deletedGroups] = await Promise.all([
    codexRequest("skills/list", { cwds: [project || home], forceReload: true }),
    canAssign ? folderRows(activeFolder, "project", warnings) : [], canAssign ? folderRows(parkedSkills(project), "parked", warnings) : [],
    library && library !== activeFolder && !roots.includes(library) ? folderRows(library, "library", warnings) : [],
    Promise.all(roots.map(root => folderRows(root, "personal", warnings))),
    Promise.all(receiptRoots(roots).map(trashRows))
  ]);
  const report = result.data.find(entry => entry.cwd === (project || home));
  if (!report) throw new Error("本机 Codex 未返回该项目的技能列表。");
  const configError = (report.errors || []).find(item => item.message?.startsWith("failed to reload config:"));
  if (configError) {
    const detail = configError.message;
    const location = detail.match(/^failed to reload config:\s*(.+?:\d+:\d+):/m)?.[1];
    const unsupportedApi = detail.includes('`wire_api = "chat"` is no longer supported');
    const explanation = unsupportedApi
      ? 'Codex 配置中的 wire_api = "chat" 已不受支持。请改为 wire_api = "responses"，确认模型服务支持该接口后点「刷新」。'
      : "Codex 读取配置失败，暂时无法加载技能。请修复配置后点「刷新」。";
    return { project, library, skills: [], warnings: [], canAssign: false, importRoot: roots[0],
      folderPicker, loadError: explanation + "\n" + (unsupportedApi && location ? "配置位置：" + location : detail) };
  }
  for (const item of report.errors || []) warnings.push([item.path, item.message].filter(Boolean).join(" · "));
  const personal = personalGroups.flat();
  for (const row of personal) row.root = managedRoot(path.dirname(row.file), roots);
  const registrations=new Map();
  const reported=await Promise.all(report.skills.map(async item=>({item,real:await fs.realpath(item.path).catch(()=>item.path)})));
  for(const {item,real} of reported){registrations.set(real,item);registrations.set(item.path,item);}
  const realFiles = new Map(local.filter(row => row.realFile).map(row => [row.realFile, row]));
  const personalFiles = new Map(personal.filter(row => row.realFile).map(row => [row.realFile, row]));
  const rows = [...local, ...personal, ...parked, ...deletedGroups.flat()];
  for (const {item,real} of reported) {
    const group = item.pluginId ? "plugin" : ({ repo: "inherited", system: "system", admin: "system" }[item.scope] || "personal");
    const own = group === "inherited" ? realFiles.get(real) || local.find(row => row.file === item.path)
      : group === "personal" ? personalFiles.get(real) || personal.find(row => row.file === item.path) : null;
    if (own) {
      Object.assign(own, { name: item.name, description: item.description, enabled: item.enabled });
      continue;
    }
    if (!project && group === "inherited") continue;
    const dir = path.dirname(item.path);
    const row = { file:item.path, realFile:real, name:item.name, description:item.description, group, enabled:item.enabled };
    const manifest=await fs.readFile(item.path,"utf8").catch(()=>null);
    if(manifest) { try { const {meta,body}=splitDocument(manifest);row.manifestName=meta.name;row.author=authorOf(meta);row.purposeContext=purposeContext(meta.description,body); } catch { /* The host can still supply its identifier. */ } }
    if (group === "personal") {
      row.root = roots.includes(path.dirname(dir)) ? path.dirname(dir) : undefined;
      row.realDir = dir;
    }
    rows.push(row);
  }
  rows.push(...libraryRows);
  for(const row of rows){
    if(row.missing || ["library","parked","trash"].includes(row.group))continue;
    const registration=registrations.get(row.file) || registrations.get(row.realFile);
    if(registration)Object.assign(row,{registered:true,enabled:registration.enabled,scope:registration.scope,pluginId:registration.pluginId});
  }
  const atProject = new Map(local.map(row => [slugOf(row), row]));
  const atParked = new Set(parked.map(slugOf));
  for (const row of rows.filter(row => ["personal", "library", "parked"].includes(row.group))) {
    const own = atProject.get(slugOf(row));
    if (own) {
      row.assigned = Boolean(own.linked && row.realDir && own.realDir === row.realDir);
      row.conflict = !row.assigned;
    } else if (row.group !== "parked" && atParked.has(slugOf(row))) row.parked = true;
  }
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file));
  return { project, library, skills: rows, warnings, canAssign, importRoot: roots[0], workspaceRoot:canAssign?activeFolder:"", folderPicker };
}

// The host's list decides membership. The project and trash also keep their local management entries.
export function codexCatalog(data) {
  return {...data,skills:data.skills.filter(row=>row.registered || ["project","parked","trash"].includes(row.group) ||
    row.group==="personal" && row.missing && row.root)};
}

async function selectedRow(args, roots, machine) {
  const data = await scan(args.project, args.library, roots);
  if (data.loadError) throw new Error(data.loadError);
  const catalog = args.codexOnly ? codexCatalog(data) : data;
  const skill = args.group === "machine" ? machine?.get(args.file) : catalog.skills.find(row => row.file === args.file && row.group === args.group);
  if (!skill) throw new Error("目录中的技能已变化，请刷新列表后再试。");
  if(args.group==="machine" && skill.file!==args.file) return {catalog,skill:{...skill,file:args.file,source:path.dirname(args.file),removable:false}};
  return { catalog, skill };
}

export async function readSkill(args, roots, machine) {
  const { skill } = await selectedRow(args, roots, machine);
  if (skill.group === "trash" || skill.missing) throw new Error("请先恢复技能来源。");
  const raw = await fs.readFile(skill.file, "utf8");
  let parsed;
  try { parsed=splitDocument(raw); } catch { /* Preserve malformed front matter for reading. */ }
  return { ...skill, manifestName:parsed?.meta.name || skill.manifestName || skill.name,
    description:parsed?.meta.description || skill.description, purposeContext:purposeContext(parsed?.meta.description || skill.description,parsed?.body || ""), raw, body:parsed?.body ?? raw };
}

async function writableFolder(project, folder) {
  for (const part of [path.join(project, ".agents"), folder]) {
    const info = await optionalStat(part, false);
    if (info && !info.isDirectory()) throw new Error("项目目标目录必须是本地目录：" + part);
    await fs.mkdir(part, { recursive: true });
  }
}

async function moveWithoutReplacing(source, parent) {
  const dest = path.join(parent, path.basename(source));
  if (await optionalStat(dest, false)) throw new Error("同名技能已存在，保留了原目录：" + dest);
  // Both operations refuse to replace a destination created by another panel.
  if (process.platform === "win32") {
    await runFile("python", ["-c", "import os,sys; os.rename(sys.argv[1],sys.argv[2])", source, dest],
      { env: { ...process.env, PYTHONUTF8: "1" } });
  } else await runFile("/bin/mv", ["-n", source, parent]);
  if (await optionalStat(source, false)) throw new Error("目标目录同时发生了变化，请重新扫描。");
}

async function copySkill(folder, root, name, args) {
  const staging = await fs.mkdtemp(path.join(path.dirname(root), ".skills-panel-import-"));
  try {
    const copy = path.join(staging, name);
    await fs.cp(folder, copy, {recursive:true, dereference:true, filter:async entry=>{
      if(path.basename(entry)===".git")return false;
      if((await fs.lstat(entry)).isSymbolicLink()){
        const relative=path.relative(folder,await fs.realpath(entry));
        if(relative.split(path.sep)[0]===".." || path.isAbsolute(relative))throw Error("技能内含指向目录外的链接，无法独立复制："+entry);
      }
      return true;
    }});
    await args.beforeWrite?.();
    args.signal?.throwIfAborted();
    await moveWithoutReplacing(copy, root);
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}

export async function assignSkill(args, roots = personalRoots, machine) {
  const { catalog, skill } = await selectedRow(args, roots, machine);
  if (!catalog.canAssign) throw new Error("请先打开一个独立的工作区。");
  const removing = args.action === "remove";
  if (removing ? skill.group !== "project" : !["parked", "library", "personal", "machine"].includes(skill.group)) {
    throw new Error("只能更改所选项目中的分配。");
  }
  const project = catalog.project;
  const source = path.dirname(skill.file);
  const active = projectSkills(project);
  await writableFolder(project, active);
  if (removing && (await fs.lstat(source)).isSymbolicLink()) {
    await fs.unlink(source);
  } else if (removing || skill.group === "parked") {
    const parked = parkedSkills(project);
    await writableFolder(project, parked);
    if (!removing && skill.missing) throw new Error("请先恢复技能来源。");
    await moveWithoutReplacing(source, removing ? parked : active);
  } else {
    if (skill.assigned) return catalog;
    if (skill.conflict) throw new Error("文件夹里已有同名技能。");
    if (skill.parked) throw new Error("请先恢复文件夹里已移出的同名技能。");
    if (skill.missing) throw new Error("找不到技能来源。");
    await copySkill(await fs.realpath(source),active,path.basename(source),args);
  }
  return scan(project, catalog.library, roots);
}

async function localDirectory(folder) {
  const info = await optionalStat(folder, false);
  if (info && !info.isDirectory()) throw new Error("目标必须是本地目录：" + folder);
  await fs.mkdir(folder, { recursive: true });
}

async function checkPersonalParent(dir, root) {
  if (!managedRoot(dir, [root])) throw new Error("只能管理个人技能目录中的技能。");
  await localDirectory(root);
  let parent = root;
  for (const part of path.relative(root, path.dirname(dir)).split(path.sep).filter(Boolean)) {
    parent = path.join(parent, part);
    await localDirectory(parent);
  }
}

export async function importPersonalSkill(args, roots = personalRoots) {
  const project = args.project ? await directory(args.project) : "";
  const library = args.library ? await directory(args.library) : "";
  const input = args.source.trim();
  const folder = await directory(path.basename(input) === "SKILL.md" ? path.dirname(input) : input);
  const file = path.join(folder, "SKILL.md");
  if (!(await optionalStat(file))?.isFile()) throw new Error("请选择直接包含 SKILL.md 的文件夹，或该 SKILL.md 文件。");
  const { meta } = splitDocument(await fs.readFile(file, "utf8"));
  const name = meta.name;
  if (typeof name !== "string" || !name.trim() || name !== name.trim() || name.startsWith(".") || /[/\\]/.test(name) || typeof meta.description !== "string" || !meta.description.trim()) {
    throw new Error("SKILL.md 文件开头需要有效的 name 和 description。");
  }
  const current = await scan(project, library, roots);
  if (current.loadError) throw new Error(current.loadError);
  if (args.place==="workspace") {
    if(!current.canAssign)throw Error("请先打开一个独立的工作区。");
    if(await optionalStat(path.join(parkedSkills(project),name),false))throw Error("请先恢复工作区里已移出的同名技能。");
    await writableFolder(project,current.workspaceRoot);
    await copySkill(folder,current.workspaceRoot,name,args);
    return scan(project,library,roots);
  }
  const root = roots[0];
  if ((await Promise.all(roots.map(r => optionalStat(path.join(r, name), false)))).some(Boolean)) {
    throw new Error("个人技能库里已有同名目录：" + name);
  }
  const destination = path.join(root, name);
  // A project that isn't open may still link to the original directory.
  for (const row of current.skills) {
    if (row.group !== "trash" || path.dirname(row.origin) !== root) continue;
    // Check the saved directory on the same volume, including case and Unicode aliases.
    const saved = path.dirname(row.file);
    if (row.origin === destination || await optionalStat(path.join(path.dirname(saved), name), false)) {
      const linked = current.skills.some(item => item.group === "project" && item.linked && item.source === row.origin);
      const impact = linked ? "工作区「" + path.basename(project) + "」仍在使用此位置。" : "其他工作区可能仍在使用此位置。";
      throw new Error("回收站中有同名技能「" + name + "」。" + impact + "请在回收站恢复原技能，或修改新技能 SKILL.md 中的 name 后再导入。");
    }
  }
  await checkPersonalParent(destination, root);
  await copySkill(folder,root,name,args);
  return scan(project, library, roots);
}

export async function managePersonalSkill(args, roots = personalRoots, machine) {
  const { catalog, skill } = await selectedRow(args, roots, machine);
  if (skill.group === "machine" && args.action === "trash") {
    if (!skill.removable || skill.file !== args.file || await fs.realpath(skill.file) !== skill.file ||
        (await fs.lstat(skill.file)).uid !== process.getuid() || catalog.skills.some(r=>r.linked && r.realFile===skill.file)) {
      throw new Error("该来源由应用管理，可以阅读或导入到个人库。");
    }
    const bin=trashFolder(roots[0]);await fs.mkdir(bin,{recursive:true});
    const slot=await fs.mkdtemp(path.join(bin,"skill-")), payload=path.join(slot,"payload");
    try {
      await fs.mkdir(payload);
      await fs.writeFile(path.join(slot,"origin.json"),JSON.stringify({kind:"manifest",origin:skill.file,name:skill.name,description:skill.description}));
      await moveWithoutReplacing(skill.file,payload);
    } catch(error) { if (!(await optionalStat(path.join(payload,"SKILL.md"),false))) await fs.rm(slot,{recursive:true,force:true}); throw error; }
    await machine.forget(skill.file);
    return scan(catalog.project,catalog.library,roots);
  }
  if (skill.kind === "manifest" && skill.group === "trash" && args.action === "restore") {
    const payload=path.dirname(skill.file), slot=path.dirname(payload);
    await moveWithoutReplacing(skill.file,await directory(path.dirname(skill.origin)));
    await fs.unlink(path.join(slot,"origin.json"));await fs.rmdir(payload);await fs.rmdir(slot);
    await machine?.restore?.(skill.origin);
    return scan(catalog.project,catalog.library,roots);
  }
  const restore = args.action === "restore";
  if (skill.group !== (restore ? "trash" : "personal") || !(restore?receiptRoots(roots):roots).includes(skill.root)) {
    throw new Error("此项由外部应用或插件提供，只能删除个人技能库中的条目。");
  }
  const origin = restore ? skill.origin : path.dirname(skill.file);
  await checkPersonalParent(origin, skill.root);
  const bin = trashFolder(skill.root);
  await localDirectory(bin);
  if (restore) {
    const payload = path.dirname(skill.file);
    await moveWithoutReplacing(payload, path.dirname(origin));
    const slot = path.dirname(path.dirname(payload));
    await fs.unlink(path.join(slot, "origin.json"));
    await fs.rmdir(path.dirname(payload));
    await fs.rmdir(slot);
    if(await optionalStat(path.join(origin,"SKILL.md"))) await machine?.restore?.(path.join(origin,"SKILL.md"));
  } else {
    const slot = await fs.mkdtemp(path.join(bin, "skill-"));
    try {
      const payload = path.join(slot, "payload");
      await fs.mkdir(payload);
      const receipt = { relative: path.relative(skill.root, origin), name: skill.name, description: skill.description,
        linked: (await fs.lstat(origin)).isSymbolicLink() };
      await fs.writeFile(path.join(slot, "origin.json"), JSON.stringify(receipt), { flag: "wx" });
      await fs.rename(origin, path.join(payload, path.basename(origin)));
    } catch (error) { await fs.rm(slot, { recursive: true, force: true }); throw error; }
    await machine?.forget?.(skill.file);
  }
  return scan(catalog.project, catalog.library, roots);
}
