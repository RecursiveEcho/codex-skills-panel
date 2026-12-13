import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pathToFileURL } from "node:url";
import { assignSkill, importPersonalSkill, managePersonalSkill, readSkill, scan, splitDocument } from "../src/skills.mjs";
import { codexRequest } from "../src/codex.mjs";
const linkType = process.platform === "win32" ? "junction" : "dir";

test("running panels survive plugin updates without hiding missing files on startup", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "skills-panel-update-"));
  const clients = [];
  t.after(async () => { for (const client of clients) await client.close(); await fs.rm(tmp, { recursive: true, force: true }); });
  const serverFile = path.resolve("plugins/skills-panel/dist/server.cjs");
  const install = path.join(tmp, "install"), missing = path.join(tmp, "missing");
  await Promise.all([fs.mkdir(install), fs.mkdir(missing)]);
  await Promise.all([fs.copyFile(serverFile, path.join(install, "server.cjs")), fs.copyFile(serverFile, path.join(missing, "server.cjs"))]);
  const panel = path.join(install, "panel.html"), missingPanel = path.join(missing, "panel.html");
  const start = async folder => {
    const client = new Client({ name: "panel-update-test", version: "1" });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(folder, "server.cjs")], env: { ...process.env }, stderr: "pipe" }));
    return client;
  };
  const stable = "ui://skills-panel/project-skills.html", legacy = "ui://skills-panel/project-skills-v6.html";
  const check = async (client, uri, html) => {
    const result = await client.readResource({ uri });
    assert.equal(result.contents[0].uri, uri);
    assert.equal(result.contents[0].text, html);
  };

  await fs.writeFile(panel, "old panel");
  const old = await start(install);
  await fs.unlink(panel); // An update removes the file before the first resource request.
  await check(old, stable, "old panel");
  await check(old, legacy, "old panel");
  await fs.writeFile(panel, "new panel");
  const current = await start(install);
  await check(current, stable, "new panel");
  await check(old, stable, "old panel");

  const incomplete = await start(missing);
  assert.ok((await incomplete.listTools()).tools.some(tool => tool.name === "open_skills_panel"));
  await assert.rejects(incomplete.readResource({ uri: stable }), /ENOENT/);
  await fs.writeFile(missingPanel, "recovered panel");
  await check(incomplete, stable, "recovered panel");
  await fs.unlink(missingPanel);
  await check(incomplete, stable, "recovered panel");
});

test("adding a skill creates an independent directory, rejects an existing copy and preserves resources", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "skills-panel-test-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const project = await fs.realpath(tmp), library = path.join(project, "library");
  const src = path.join(library, "my-skill"), sourceFile = path.join(src, "SKILL.md");
  const raw = "---\nname: my-skill\nmetadata:\n  author: Sample Author\ndescription: >\n  First line\n  second line.\n---\n# Quick check\n\n1. Read the input.\n";
  await fs.mkdir(path.join(src, "references"), { recursive: true });
  await fs.writeFile(sourceFile, raw); await fs.writeFile(path.join(src, "references", "tip.txt"), "Keep me");
  const args = { project, library, file: sourceFile, group: "library" };
  const before = await scan(project, library);
  assert.equal(before.skills.find(s => s.file === sourceFile).description, "First line second line.\n");
  assert.equal(before.skills.find(s => s.file === sourceFile).author,"Sample Author");
  const first = await readSkill(args);
  assert.equal(first.raw, raw); assert.match(first.body, /^# Quick check/);
  let state = await assignSkill({ ...args, action: "add" });
  let own = state.skills.find(s => s.group === "project" && s.name === "my-skill");
  assert.equal(own.linked,false);
  assert.ok((await fs.lstat(path.dirname(own.file))).isDirectory());
  assert.notEqual(await fs.realpath(own.file), await fs.realpath(sourceFile));
  await assert.rejects(assignSkill({...args,action:"add"}),/同名/);
  await fs.appendFile(sourceFile,"Updated at the source.\n");
  assert.equal((await readSkill({project,library,file:own.file,group:"project"})).raw,raw);
  await fs.appendFile(own.file,"Local settings\n");
  assert.equal(await fs.readFile(path.join(path.dirname(own.file), "references", "tip.txt"), "utf8"), "Keep me");
  state = await assignSkill({ project, library, file: own.file, group: "project", action: "remove" });
  assert.equal(await fs.readFile(sourceFile, "utf8"), raw + "Updated at the source.\n");
  assert.ok(!state.skills.some(s => s.group === "project" && s.name === "my-skill"));
  await assert.rejects(readSkill({ ...args, file: path.join(project, "anything.txt") }), /刷新/);
});

test("direct import and cross-workspace copies stay independent across edit, removal and restore", async t=>{
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"skills-panel-direct-")));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const [source,a,b]=["source","workspace-a","workspace-b"].map(p=>path.join(tmp,p));
  await Promise.all([source,a,b].map(p=>fs.mkdir(p)));
  const roots=[path.join(tmp,"main","skills")], name="isolated-skill";
  const raw="---\nname: isolated-skill\ndescription: 测试技能\n---\n原始正文";
  await fs.writeFile(path.join(source,"SKILL.md"),raw);
  await fs.writeFile(path.join(source,"asset.txt"),"resource");
  const local=project=>path.join(project,".agents","skills",name,"SKILL.md");
  const intoA={source,project:a,place:"workspace"};
  await importPersonalSkill(intoA,roots);
  assert.ok((await fs.lstat(path.dirname(local(a)))).isDirectory());
  await assert.rejects(fs.stat(roots[0]),{code:"ENOENT"});
  await assert.rejects(importPersonalSkill(intoA,roots),/同名/);
  await importPersonalSkill({project:b,source,place:"main"},roots);
  const main=path.join(roots[0],name,"SKILL.md");
  await assignSkill({project:b,file:main,group:"personal",action:"add"},roots);
  assert.ok((await fs.lstat(path.dirname(local(b)))).isDirectory());
  await fs.appendFile(local(a)," A");
  await fs.appendFile(local(b)," B");
  const removed=await assignSkill({project:a,file:local(a),group:"project",action:"remove"},roots);
  await assert.rejects(importPersonalSkill(intoA,roots),/已移出/);
  await assignSkill({project:a,file:removed.skills.find(r=>r.group==="parked").file,group:"parked",action:"add"},roots);
  assert.equal(await fs.readFile(local(a),"utf8"),raw+" A");
  assert.equal(await fs.readFile(local(b),"utf8"),raw+" B");
  assert.equal(await fs.readFile(main,"utf8"),raw);
  assert.equal(await fs.readFile(path.join(path.dirname(local(b)),"asset.txt"),"utf8"),"resource");
  await assert.rejects(importPersonalSkill({...intoA,project:""},roots),/工作区/);
});

test("personal import, removable project link, trash, restore and same-name protection", async t => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skills-panel-personal-")));
  t.after(() => fs.rm(tmp, {recursive:true,force:true}));
  const project = path.join(tmp, "Downloads"), source = path.join(tmp, "incoming");
  const roots = [path.join(tmp, "personal", "skills")], slug = "panel-fixture";
  const original = path.join(source, "SKILL.md"), imported = path.join(roots[0], slug, "SKILL.md");
  const link = path.join(project, ".agents", "skills", slug), homeFile = path.join(link, "SKILL.md");
  const raw = "---\nname: panel-fixture\ndescription: Example skill\n---\n# Instructions\n";
  await fs.mkdir(project); await fs.mkdir(path.join(source, "scripts"), {recursive:true});
  await fs.writeFile(original, raw); await fs.writeFile(path.join(source,"scripts","fixture.txt"),"resource");
  await assert.rejects(importPersonalSkill({project,source:project}, roots), /SKILL.md/);
  let d = await importPersonalSkill({project,source:original}, roots);
  const item = (group) => d.skills.find(s=>s.name===slug && s.group===group);
  const selected = group => ({project, file:item(group).file,group});
  assert.equal(item("personal").file,imported); assert.equal(await fs.readFile(imported,"utf8"),raw);
  assert.equal(await fs.readFile(path.join(path.dirname(imported),"scripts","fixture.txt"),"utf8"),"resource");
  await assert.rejects(importPersonalSkill({project,source},roots),/同名/);
  // Existing links must remain readable and removable after switching to direct copies.
  await fs.mkdir(path.dirname(link),{recursive:true});
  await fs.symlink(path.dirname(imported),link,linkType);
  d=await scan(project,"",roots);
  assert.equal(await fs.realpath(link),path.dirname(imported)); assert.ok(item("personal").assigned);
  await assert.rejects(managePersonalSkill({...selected("project"),action:"trash"},roots),/个人技能库/);
  d=await managePersonalSkill({...selected("personal"),action:"trash"},roots);
  assert.equal(item("personal"),undefined); assert.ok(item("project").missing); assert.ok(item("trash"));
  assert.ok((await fs.lstat(link)).isSymbolicLink()); await assert.rejects(fs.stat(imported),{code:"ENOENT"});
  // Importing from a different chat must not reconnect this project to another skill.
  const other = path.join(tmp,"other");
  await fs.mkdir(other);
  const incoming = path.join(other,"SKILL.md");
  await fs.writeFile(incoming,raw.replace("Instructions","Different instructions"));
  await assert.rejects(importPersonalSkill({project,source:incoming},roots),/工作区「Downloads」仍在使用/);
  await assert.rejects(importPersonalSkill({project:other,source:incoming},roots),/回收站.*恢复.*name/);
  await assert.rejects(fs.stat(homeFile),{code:"ENOENT"});
  assert.equal(await fs.readFile(item("trash").file,"utf8"),raw);
  await fs.writeFile(incoming,raw.replace(slug,slug+"-new"));
  await importPersonalSkill({project:other,source:incoming},roots);
  await assert.rejects(fs.stat(homeFile),{code:"ENOENT"});
  await fs.mkdir(path.dirname(imported)); await fs.writeFile(imported,raw+"occupied");
  await assert.rejects(managePersonalSkill({...selected("trash"),action:"restore"},roots),/同名/);
  assert.equal(await fs.readFile(imported,"utf8"),raw+"occupied"); await fs.rm(path.dirname(imported),{recursive:true});
  d=await managePersonalSkill({...selected("trash"),action:"restore"},roots);
  assert.equal(item("trash"),undefined); assert.equal(await fs.readFile(homeFile,"utf8"),raw);
  assert.equal(await fs.readFile(path.join(roots[0],slug+"-new","SKILL.md"),"utf8"),raw.replace(slug,slug+"-new"));
  d=await assignSkill({...selected("project"),action:"remove"},roots);
  assert.equal(item("project"),undefined); assert.equal(await fs.readFile(imported,"utf8"),raw);
  assert.equal(await fs.readFile(original,"utf8"),raw);
  // Deleting a relative personal symlink only removes that library entry, then restores it verbatim.
  const alias=path.join(roots[0],"alias");const rel=path.relative(roots[0],source);
  await fs.symlink(process.platform==="win32"?source:rel,alias,linkType);const aliasArgs={project,file:path.join(alias,"SKILL.md"),group:"personal"};
  d=await managePersonalSkill({...aliasArgs,action:"trash"},roots);
  const removed=d.skills.find(s=>s.group==="trash" && s.origin===alias);
  assert.ok(removed.linked);assert.equal(await fs.readFile(original,"utf8"),raw);
  await managePersonalSkill({project,file:removed.file,group:"trash",action:"restore"},roots);
  if(process.platform!=="win32")assert.equal(await fs.readlink(alias),rel);
  assert.equal(await fs.realpath(alias),await fs.realpath(source));
});

test("an existing real project directory can be parked and restored; broken project links can be removed", async t => {
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"skills-panel-legacy-")));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const project=path.join(tmp,"project"), store=path.join(tmp,"store"), folder=path.join(project,".agents","skills","legacy");
  const original="---\nname: legacy\ndescription: Local\n---\nUnpublished edits.";
  await fs.mkdir(folder,{recursive:true}); await fs.writeFile(path.join(folder,"SKILL.md"),original);
  await fs.mkdir(path.join(store,"legacy"),{recursive:true});await fs.writeFile(path.join(store,"legacy","SKILL.md"),original);
  const context={project,library:store};const file=path.join(folder,"SKILL.md");
  await assert.rejects(assignSkill({...context,group:"library",file:path.join(store,"legacy","SKILL.md"),action:"add"}),/同名/);
  let d=await assignSkill({...context,group:"project",file,action:"remove"});
  const parked=d.skills.find(s=>s.group==="parked" && s.name==="legacy");
  d=await assignSkill({...context,group:"parked",file:parked.file,action:"add"});
  assert.equal(await fs.readFile(file,"utf8"),original); assert.ok(!d.skills.find(s=>s.file===file).linked);
  const broken=path.join(path.dirname(folder),"unavailable");
  await fs.symlink(path.join(tmp,"absent"),broken,linkType);
  const brokenArgs={...context,group:"project",file:path.join(broken,"SKILL.md")};
  assert.ok((await scan(project,store)).skills.find(s=>s.file===brokenArgs.file).missing);
  await assignSkill({...brokenArgs,action:"remove"}); await assert.rejects(fs.lstat(broken),{code:"ENOENT"});
});

test("writes do not go through a linked .agents directory", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-panel-links-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, "project"), outside = path.join(root, "other");
  const lib = path.join(root, "library"), file = path.join(lib, "outside-check", "SKILL.md");
  await Promise.all([fs.mkdir(project),fs.mkdir(outside),fs.mkdir(path.dirname(file),{recursive:true})]);
  await fs.symlink(outside, path.join(project, ".agents"), linkType);
  await fs.writeFile(file, "---\nname: outside-check\ndescription: Fixture\n---\nOriginal");
  await assert.rejects(assignSkill({ project, library: lib, file: await fs.realpath(file), group:"library", action:"add" }), /本地目录/);
  assert.deepEqual(await fs.readdir(outside), []);
});

test("installed-format server advertises one thread entry, serves HTML and reads real Markdown through MCP", async t => {
  const serverPath = path.resolve("plugins/skills-panel/dist/server.cjs");
  const client = new Client({ name: "panel-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath], env: { ...process.env }, stderr: "pipe" }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const entry = tools.find(tool => tool.name === "open_skills_panel");
  assert.equal(entry.title, "管理 Skills");
  assert.deepEqual(entry._meta["openai/ui"].entrypoints,[{type:"thread"}]);
  const { contents } = await client.readResource({ uri: entry._meta.ui.resourceUri });
  assert.equal(contents[0].mimeType,"text/html;profile=mcp-app");
  assert.equal(entry._meta.ui.resourceUri,"ui://skills-panel/project-skills.html");
  for (let version = 1; version <= 8; version++) {
    const oldUri = `ui://skills-panel/project-skills-v${version}.html`;
    const oldResource = await client.readResource({ uri: oldUri });
    assert.equal(oldResource.contents[0].uri, oldUri);
    assert.equal(oldResource.contents[0].text, contents[0].text);
  }
  assert.match(contents[0].text, /查看原文/);
  assert.match(contents[0].text, /主 Agent/);
  assert.match(contents[0].text,/当前工作区/);
  assert.doesNotMatch(contents[0].text, /移除引用|已引用|引用到|id="folders"|id="project-form"/);
  assert.ok(tools.some(tool=>tool.name==="import_personal_skill"));
  assert.ok(tools.some(tool=>tool.name==="manage_personal_skill"));
  assert.ok(tools.some(tool=>tool.name==="recommend_project_skills"));
  const project = await fs.mkdtemp(path.join(os.tmpdir(),"skills-panel-mcp-"));
  t.after(() => fs.rm(project, {recursive:true,force:true}));
  const folder = path.join(project,".agents","skills","panel-check");
  await fs.mkdir(folder,{recursive:true});
  const body = "---\nname: panel-check\ndescription: A smoke check.\n---\n# Original\n";
  await fs.writeFile(path.join(folder,"SKILL.md"),body);
  const listing = await client.callTool({name:"list_project_skills",arguments:{project}});
  assert.ok(!listing.isError);
  const row = listing.structuredContent.skills.find(s=>s.name==="panel-check"&&s.group==="project");
  const doc = await client.callTool({name:"read_project_skill",arguments:{project,file:row.file,group:row.group}});
  assert.equal(doc.structuredContent.raw,body);
  const foreign=path.join(project,".gemini","skills","panel-check","SKILL.md");
  await fs.mkdir(path.dirname(foreign),{recursive:true});await fs.writeFile(foreign,body);
  const list=async args=>(await client.callTool({name:"list_machine_skills",arguments:{project,...args}})).structuredContent;
  const native=(await codexRequest("skills/list",{cwds:[project],forceReload:true})).data[0].skills;
  const ids=await Promise.all(native.map(async skill=>{
    const {meta}=splitDocument(await fs.readFile(skill.path,"utf8"));return String(meta.name||skill.name).trim().normalize("NFC").toLowerCase();
  }));
  const main=await list({refresh:true}), space=await list({place:"workspace"});
  assert.equal(main.total+space.total,new Set(ids).size);
  assert.equal((await list({skillId:"panel-check"})).locations.length,0);
  assert.deepEqual((await list({place:"workspace",skillId:"panel-check"})).locations.map(r=>r.file),[row.file]);
  assert.ok(!(await list({skillId:"panel-check"})).locations.some(r=>r.file===foreign));
  assert.equal((await list({query:foreign,candidates:true})).matched,0);
  for(const group of ["machine","library","personal"]){
    const bad={project,group,file:foreign,library:path.dirname(path.dirname(foreign))};
    assert.equal((await client.callTool({name:"read_project_skill",arguments:bad})).isError,true);
    assert.equal((await client.callTool({name:"manage_personal_skill",arguments:{...bad,action:"trash"}})).isError,true);
  }
  assert.equal(await fs.readFile(foreign,"utf8"),body);
});

test("sidebar rebinds to changing host roots and refuses assignments from the previous chat folder", async t=>{
  const temp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"skills-chat-switch-")));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const a=path.join(temp,"project-a"), b=path.join(temp,"project-b");
  await Promise.all([fs.mkdir(a),fs.mkdir(b)]);
  let active=a;
  const client=new Client({name:"roots-host",version:"1"},{capabilities:{roots:{listChanged:true}}});
  client.setRequestHandler(ListRootsRequestSchema,async()=>({roots:active?[{uri:pathToFileURL(active).href}]:[]}));
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve("plugins/skills-panel/dist/server.cjs")],env:{...process.env},stderr:"pipe"}));
  t.after(()=>client.close());
  const context=async()=>(await client.callTool({name:"skills_context",arguments:{}})).structuredContent;
  assert.equal((await context()).project,a);active=b;assert.equal((await context()).project,b);
  const stale=await client.callTool({name:"set_project_skill",arguments:{project:a,file:path.join(a,"missing","SKILL.md"),group:"personal",action:"add"}});
  assert.equal(stale.isError,true);assert.match(stale.content[0].text,/文件夹已切换/);
  const incoming=path.join(temp,"new-skill");
  await fs.mkdir(incoming);
  const raw="---\nname: local-workspace-check\ndescription: 本地技能\n---\n正文";
  await fs.writeFile(path.join(incoming,"SKILL.md"),raw);
  const install=project=>client.callTool({name:"import_personal_skill",arguments:{project,place:"workspace",source:incoming}});
  assert.equal((await install(a)).isError,true);
  assert.equal((await install(b)).isError,undefined);
  const installed=path.join(b,".agents","skills","local-workspace-check");
  assert.ok((await fs.lstat(installed)).isDirectory());
  assert.equal(await fs.readFile(path.join(installed,"SKILL.md"),"utf8"),raw);
  await assert.rejects(fs.stat(path.join(a,".agents","skills","local-workspace-check")),{code:"ENOENT"});
  const staleRecommendation=await client.callTool({name:"recommend_project_skills",arguments:{project:a}});
  assert.equal(staleRecommendation.isError,true);assert.match(staleRecommendation.content[0].text,/文件夹已切换/);
  active=a;assert.equal((await context()).project,a);
  active="";const detached=await context();assert.equal(detached.project,"");assert.equal(detached.canAssign,false);assert.ok(Array.isArray(detached.skills));
});

test("an unpersisted thread keeps the personal library available and follows a host project root", async t => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skills-unpersisted-thread-")));
  const clients = [];
  t.after(async () => { for (const client of clients) await client.close(); await fs.rm(temp, { recursive: true, force: true }); });
  const project = path.join(temp, "project"), configHome = path.join(temp, "codex");
  const personal = path.join(configHome, "skills", "personal-fixture", "SKILL.md");
  const local = path.join(project, ".agents", "skills", "local-fixture", "SKILL.md");
  await Promise.all([fs.mkdir(path.dirname(personal), { recursive: true }), fs.mkdir(path.dirname(local), { recursive: true })]);
  await fs.writeFile(personal, "---\nname: personal-fixture\ndescription: Personal fixture\n---\n# Personal\n");
  await fs.writeFile(local, "---\nname: local-fixture\ndescription: Local fixture\n---\n# Local\n");
  const threadId = "00000000-0000-4000-8000-000000000001";
  const meta = { thread_id: threadId };
  const transport = () => new StdioClientTransport({ command: process.execPath,
    args: [path.resolve("plugins/skills-panel/dist/server.cjs")], env: { ...process.env, CODEX_HOME: configHome }, stderr: "pipe" });

  const noRoots = new Client({ name: "unpersisted-thread", version: "1" });
  await noRoots.connect(transport());
  clients.push(noRoots);
  const call = (name, args = {}) => noRoots.callTool({ name, arguments: args, _meta: meta });
  const initial = await call("skills_context");
  assert.equal(initial.isError, undefined);
  assert.equal(initial.structuredContent.project, "");
  assert.equal(initial.structuredContent.loadError, undefined);
  assert.equal(initial.structuredContent.canAssign, false);
  assert.match(initial.structuredContent.notice, /主 Agent/);
  const library = await call("list_machine_skills", { project: "", contextId: threadId, query: "personal-fixture" });
  assert.equal(library.isError, undefined);
  assert.equal(library.structuredContent.matched, 1);
  const assign = await call("set_project_skill", { project: "", contextId: threadId, file: personal, group: "personal", action: "add" });
  assert.equal(assign.isError, true);
  assert.match(assign.content[0].text, /没有关联本地项目/);

  let activeRoot = "";
  const withRoots = new Client({ name: "unpersisted-roots", version: "1" }, { capabilities: { roots: { listChanged: true } } });
  withRoots.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: activeRoot ? [{ uri: pathToFileURL(activeRoot).href }] : [] }));
  await withRoots.connect(transport());
  clients.push(withRoots);
  const context = async () => (await withRoots.callTool({ name: "skills_context", arguments: {}, _meta: meta })).structuredContent;
  assert.equal((await context()).project, "");
  activeRoot = project;
  const active = await context();
  assert.equal(active.project, project);
  assert.ok(active.skills.some(skill => skill.file === local));
  activeRoot = path.join(temp, "deleted-project");
  const missing = await context();
  assert.equal(missing.project, "");
  assert.equal(missing.loadError, undefined);
});

test("a Codex configuration error blocks misleading results and recovers after the config is fixed", async t => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skills-config-error-")));
  const project = path.join(temp, "project"), configHome = path.join(temp, "codex");
  const existing = path.join(project, ".agents", "skills", "existing", "SKILL.md");
  const source = path.join(temp, "incoming"), config = path.join(configHome, "config.toml");
  const doc = "---\nname: existing\ndescription: Existing skill\n---\n# Instructions\n";
  await Promise.all([fs.mkdir(path.dirname(existing), { recursive: true }), fs.mkdir(configHome), fs.mkdir(source)]);
  await fs.writeFile(existing, doc);
  await fs.writeFile(path.join(source, "SKILL.md"), doc.replace("existing", "incoming"));
  const configWith = api => `[model_providers.fixture]\nname = "fixture"\nbase_url = "https://example.com/v1"\nwire_api = "${api}"\n`;
  await fs.writeFile(config, configWith("chat"));

  const client = new Client({ name: "config-error-test", version: "1" }, { capabilities: { roots: { listChanged: true } } });
  t.after(async () => { await client.close(); await fs.rm(temp, { recursive: true, force: true }); });
  client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [{ uri: pathToFileURL(project).href }] }));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve("plugins/skills-panel/dist/server.cjs")],
    env: { ...process.env, CODEX_HOME: configHome }, stderr: "pipe" }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const failure = await call("skills_context");
  assert.equal(failure.isError, undefined);
  assert.match(failure.structuredContent.loadError, /wire_api = "chat".*不受支持/);
  assert.match(failure.structuredContent.loadError, /wire_api = "responses"/);
  assert.equal(failure.structuredContent.canAssign, false);
  const list = await call("list_machine_skills", { project, refresh: true });
  assert.equal(list.isError, true);
  assert.match(list.content[0].text, /无法|不受支持/);
  const remove = await call("set_project_skill", { project, file: existing, group: "project", action: "remove" });
  assert.equal(remove.isError, true);
  assert.equal(await fs.readFile(existing, "utf8"), doc);
  const imported = await call("import_personal_skill", { project, source });
  assert.equal(imported.isError, true);
  await assert.rejects(fs.stat(path.join(configHome, "skills", "incoming")), { code: "ENOENT" });
  const remote = await call("import_personal_skill", { project, source: "https://example.com/skill.zip" });
  assert.equal(remote.isError, true);
  assert.match(remote.content[0].text, /不受支持/);

  await fs.writeFile(config, configWith("responses"));
  const recovered = await call("skills_context");
  assert.equal(recovered.isError, undefined);
  assert.equal(recovered.structuredContent.loadError, undefined);
  assert.ok(recovered.structuredContent.skills.some(skill => skill.file === existing));
  const recoveredList = await call("list_machine_skills", { project, refresh: true });
  assert.equal(recoveredList.isError, undefined);
  assert.equal(typeof recoveredList.structuredContent.total, "number");
  await fs.writeFile(config, configWith("chat"));
  const changed = await call("list_machine_skills", { project });
  assert.equal(changed.isError, true);
  assert.match(changed.content[0].text, /不受支持/);
});
