import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { createMachineIndex } from "../src/discovery.mjs";
import { codexLibraryPage, libraryPage } from "../src/library-view.mjs";
import { managePersonalSkill, readSkill } from "../src/skills.mjs";
import { createRemoteImporter, remoteLocation } from "../src/remote-import.mjs";

async function scratch(t) {
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"skills-library-test-")));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
const doc="---\nname: library-check\ndescription: Identify a new source.\n---\n# Read this\n";
const legacyIndex = { skip: process.platform === "win32" };
const python = process.platform === "win32" ? "python" : "python3";

test("whole-machine index includes hidden tools and ordinary folders, deduplicates hardlinks and aliases and survives reopening",legacyIndex,async t=>{
  const root=await scratch(t), machineRoot=path.join(root,"disk"), file=path.join(machineRoot,"outside","SKILL.md");
  const alias=path.join(machineRoot,".another-agent","skills","check");
  await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,doc);
  await fs.mkdir(path.dirname(alias),{recursive:true});await fs.symlink(path.dirname(file),alias);
  const hard=path.join(machineRoot,"same-file","SKILL.md");await fs.mkdir(path.dirname(hard));await fs.link(file,hard);
  const trash=path.join(machineRoot,".skills-panel-trash","snapshot","SKILL.md");await fs.mkdir(path.dirname(trash),{recursive:true});await fs.writeFile(trash,doc);
  const independent=path.join(machineRoot,"project","SKILL.md");await fs.mkdir(path.dirname(independent));await fs.writeFile(independent,doc.replace("library-check","second-copy"));
  const opts={roots:[machineRoot],cache:path.join(root,"store","machine.json")};
  const index=createMachineIndex(opts);t.after(()=>index.close());
  await index.start();await index.ready();
  const page=index.page({includeArchived:true});assert.equal(page.total,2);assert.equal(page.error,"");assert.ok(!index.get(trash));
  const group=index.get(file);assert.ok(group);assert.equal(index.get(hard),group);assert.equal(index.get(path.join(alias,"SKILL.md")),group);
  assert.equal(index.page({query:".another-agent",includeArchived:true}).matched,1);
  const reopened=createMachineIndex(opts);t.after(()=>reopened.close());await reopened.start();assert.equal(reopened.page({includeArchived:true}).total,2);
});

test("library groups by manifest name across apps before search and pagination, filtering individual locations",()=>{
  const base="/Users/example/";
  const row=(dir,name,description=name)=>({file:base+dir+"/SKILL.md",group:"machine",name,description,removable:true});
  const codex=row(".codex/skills/gather","gather","Read logs");
  const claude=row(".claude/skills/collector","Gather","Organize notes");
  const cursor=row(".cursor/skills/collector","gather","Organize notes");
  const builtin=row(".codex/plugins/cache/vendor/tool/1/skills/gather","gather");
  const active={...builtin,group:"plugin",name:"tool:gather"};
  const stored=row(".cache/local/source","keep-source");
  const linked={...stored,file:base+".agents/skills/keep-source/SKILL.md",realFile:stored.file,linked:true,group:"personal"};
  const disk=[codex,claude,cursor,builtin,stored,row("Documents/Codex-backup-2026/kit/gather","gather"),
    row("Downloads/skills-archive/abandoned","abandoned"),row(".npm/_npx/saved/another","another"),
    row("work/skills/backup-restore","backup-restore"),row("work/skills/cache-clean","cache-clean")];
  for(let i=0;i<45;i++)disk.push(row("work/skill-"+i,"skill-"+i));
  const catalog=[active,linked,{...codex,group:"personal",root:base+".codex/skills"}];
  const page=opts=>libraryPage(disk,catalog,opts);
  const found=page({query:"gather"});assert.equal(found.matched,1);assert.equal(found.skills[0].locationCount,4);
  assert.equal(page({query:".cursor/skills/collector"}).matched,1);
  assert.equal(page({query:"tool:gather"}).matched,1);
  const locs=page({skillId:"gather"}).locations;
  assert.deepEqual(locs.filter(r=>!r.archived).map(r=>r.provider).sort(),["Claude","Codex","Codex 插件","Cursor"].sort());
  assert.ok(locs.some(r=>r.archived==="备份"));assert.equal(page({query:"abandoned"}).matched,0);
  assert.equal(page({includeArchived:true,query:"abandoned"}).matched,1);
  assert.equal(page({query:"keep-source"}).skills[0].locationCount,1);
  assert.equal(page({query:"backup-restore"}).matched,1);assert.equal(page({query:"cache-clean"}).matched,1);
  const first=page({}),next=page({offset:40});
  assert.equal(first.total,49);assert.equal(first.skills.length,40);
  assert.equal(new Set([...first.skills,...next.skills].map(r=>r.skillId)).size,first.total);
});

test("read, delete and restore just the chosen installation of a shared name",legacyIndex,async t=>{
  const temp=await scratch(t), roots=[".codex",".claude",".cursor"].map(s=>path.join(temp,s,"skills"));
  const files=roots.map(r=>path.join(r,"shared","SKILL.md"));
  const originals=files.map((_,i)=>doc.replace("library-check","shared").replace("# Read this","# Source "+i));
  for(const [i,file] of files.entries()){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,originals[i]);}
  const machine=createMachineIndex({roots,cache:path.join(temp,"index.json")});t.after(()=>machine.close());
  await machine.start();await machine.ready();
  const opts={includeArchived:true,query:"shared"};
  assert.equal(machine.page(opts).skills[0].locationCount,3);
  const chosen={project:temp,file:files[1],group:"personal"};
  assert.equal((await readSkill(chosen,roots,machine)).raw,originals[1]);
  const result=await managePersonalSkill({...chosen,action:"trash"},roots,machine);
  assert.equal(machine.page(opts).skills[0].locationCount,2);
  assert.equal(await fs.readFile(files[0],"utf8"),originals[0]);assert.equal(await fs.readFile(files[2],"utf8"),originals[2]);
  const bin=result.skills.find(s=>s.group==="trash");
  await managePersonalSkill({...chosen,file:bin.file,group:"trash",action:"restore"},roots,machine);
  assert.equal(machine.page(opts).skills[0].locationCount,3);assert.equal(await fs.readFile(files[1],"utf8"),originals[1]);
});

test("Codex counts only host registrations and their current project aliases in every view",()=>{
  const p="/Users/example/";
  const row=(dir,group,name,registered=false,enabled=true)=>({file:p+dir+"/SKILL.md",group,name,registered,enabled,description:"Read notes."});
  const installed=row(".codex/skills/notes","personal","notes",true);
  const project={...installed,file:p+"work/.agents/skills/notes/SKILL.md",group:"project",linked:true,realFile:installed.file};
  const plugin={...row(".codex/plugins/cache/installed/skills/notes","plugin","writer:notes",true),manifestName:"notes"};
  const system=row(".codex/skills/.system/old","system","old",true,false);
  const unrelated=[".gemini/config/plugins/codex-migrated/skills/notes",".claude/skills/notes",".cursor/skills/notes","work/node_modules/skills/notes","work/backup/notes"];
  const rows=[installed,project,plugin,system,...unrelated.map(dir=>row(dir,"personal","notes")),
    row(".codex/skills/broken","personal","broken"),row("work/.agents/disabled-skills/parked","parked","parked"),
    row(".agents/.skills-panel-trash/old","trash","discarded"),row("work/.agents/skills/unregistered","project","unregistered")];
  const page=opts=>codexLibraryPage(rows,opts);
  assert.equal(page({}).total,2);assert.equal(page({}).disabled,1);
  assert.equal(page({query:"notes"}).skills[0].locationCount,2);
  assert.equal(page({place:"workspace"}).total,1);
  assert.equal(page({place:"workspace",category:"个人安装"}).skills[0].group,"project");
  assert.deepEqual(page({skillId:"notes",includeArchived:true}).locations.map(r=>r.file),[installed.file,plugin.file]);
  for(const excluded of ["gemini","cursor","claude","node_modules","backup","unregistered","discarded","parked","broken"]){
    assert.equal(page({query:excluded,includeArchived:true}).matched,0);
  }
  assert.equal(page({candidates:true}).total,1);
});
test("source filtering counts unique skills, keeps aliases and only trusts built-in channels",()=>{
  const row=(name,group,data={})=>({name,group,registered:true,file:"/skills/"+group+"/"+name+"/SKILL.md",...data});
  const local=row("notes","personal",{root:"/skills",author:"OpenAI"});
  const rows=[local,{...local,file:"/shared/notes/SKILL.md",linked:true},
    row("notes","project",{linked:true}),row("notes","plugin",{pluginId:"docs@openai-primary-runtime"}),
    row("history","plugin",{pluginId:"history@openai-bundled"}),row("created","system",{scope:"system"}),
    row("managed","system",{scope:"admin"}),row("curated","plugin",{pluginId:"vendor@openai-curated-remote"}),
    row("spoof","plugin",{pluginId:"tool@openai-bundled-elsewhere"})];
  const page=opts=>codexLibraryPage(rows,opts);
  assert.deepEqual(page({}).sourceCounts,{"个人安装":4,"官方自带":3});
  assert.equal(page({category:"个人安装",query:"OpenAI"}).skills[0].hasDelete,true);
  assert.equal(page({query:"管理员配置"}).matched,1);
  assert.equal(page({query:"官方"}).matched,3);
  const official=page({category:"官方自带",query:"notes"}).skills[0];
  assert.equal(official.group,"plugin");
  assert.equal(official.locationCount,1);
  assert.equal(official.hasDelete,false);
  assert.equal(page({category:"官方自带",query:"个人安装"}).matched,0);
  assert.equal(page({skillId:"notes",category:"官方自带"}).locations.length,1);
  assert.equal(page({skillId:"notes",category:"个人安装"}).locations.length,2);
  assert.equal(page({skillId:"notes",place:"workspace"}).locations.length,1);
  assert.equal(page({query:"notes"}).matched,2);
});
test("Windows paths identify shared Codex skills",()=>{
  const row={file:"C:\\Users\\example\\.agents\\skills\\notes\\SKILL.md",group:"personal",name:"notes",registered:true,description:"Read notes."};
  assert.equal(codexLibraryPage([row],{skillId:"notes"}).locations[0].provider,"共享技能");
});
test("deleting an external personal manifest preserves the project directory and restores the exact file; no program package removal",legacyIndex,async t=>{
  const root=await scratch(t), view=path.join(root,"work"), scanRoot=path.join(root,"other");
  const source=path.join(scanRoot,"workspace","SKILL.md"), owned=path.join(scanRoot,"Vendor.app","Resources","SKILL.md");
  for(const file of [source,owned]){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,doc);}
  await fs.mkdir(view);const neighbor=path.join(path.dirname(source),"package.json");await fs.writeFile(neighbor,"keep me");
  const personal=[path.join(root,"account","skills")];const cache=path.join(root,"index.json");
  const machine=createMachineIndex({roots:[scanRoot],cache});t.after(()=>machine.close());
  await machine.start();await machine.ready();
  const select={project:view,file:source,group:"machine"};
  assert.equal((await readSkill(select,personal,machine)).raw,doc);
  await assert.rejects(managePersonalSkill({...select,file:owned,action:"trash"},personal,machine),/来源|应用/);
  let refreshed=await managePersonalSkill({...select,action:"trash"},personal,machine);assert.equal(machine.get(source),undefined);
  const deleted=refreshed.skills.find(s=>s.group==="trash"&&s.origin===source);assert.ok(deleted);
  assert.equal(await fs.readFile(neighbor,"utf8"),"keep me");
  const restore={project:view,file:deleted.file,group:"trash",action:"restore"};
  await fs.writeFile(source,"now occupied");await assert.rejects(managePersonalSkill(restore,personal,machine),/同名/);
  await fs.unlink(source);refreshed=await managePersonalSkill(restore,personal,machine);
  assert.equal(await fs.readFile(source,"utf8"),doc);assert.ok(machine.get(source));assert.ok(!refreshed.skills.some(s=>s.group==="trash"));assert.equal(await fs.readFile(owned,"utf8"),doc);
});
test("GitHub, raw file, skills.sh, and direct HTTPS addresses resolve to the requested source",()=>{
  assert.equal(remoteLocation("anthropics/skills").repo,"anthropics/skills");
  assert.equal(remoteLocation("https://skills.sh/company/repo/handbook").slug,"handbook");
  assert.equal(remoteLocation("https://github.com/team/repo/blob/feature/doc/nested/SKILL.md").refPath,"feature/doc/nested/SKILL.md");
  assert.equal(remoteLocation("https://raw.githubusercontent.com/team/repo/refs/heads/main/skills/writer/SKILL.md").refPath,"main/skills/writer/SKILL.md");
  assert.equal(remoteLocation("https://example.org/skill.zip").url,"https://example.org/skill.zip");
  assert.throws(()=>remoteLocation("http://example.org/skill"),/HTTPS/);
});
test("a cancelled download never installs and a single result still waits for the panel to commit",async t=>{
  const importer=createRemoteImporter(path.resolve("src/skill_archive.py"));
  t.after(()=>importer.close());
  const source="https://example.test/SKILL.md", started=Promise.withResolvers();
  const controller=new AbortController();
  let installs=0;
  const install=async folder=>{installs++;return fs.readFile(path.join(folder,"SKILL.md"),"utf8");};
  t.mock.method(globalThis,"fetch",async (url,{signal})=>{
    started.resolve(signal);
    return {url,ok:true,body:[Buffer.from(doc)]};
  });
  const pending=importer.use({source,prepare:"first"},install,controller.signal);
  const network=await started.promise;
  controller.abort();
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(network.aborted,true);
  const staged=await importer.use({source,prepare:"second"},install);
  assert.equal(staged.ticket,"second");
  assert.deepEqual(staged.choices,["."]);
  assert.equal(installs,0);
  assert.equal(await importer.use({source,ticket:staged.ticket},install),doc);
  const abandoned=await importer.use({source,prepare:"abandoned"},install);
  await importer.discard(abandoned.ticket);
  await assert.rejects(importer.use({source,ticket:abandoned.ticket},install),/过期/);
  assert.equal(installs,1);
});

test("ZIP import selects one complete skill, preserves executable resources and rejects escaping paths",async t=>{
  const root=await scratch(t), zip=path.join(root,"sample.zip"), bad=path.join(root,"unsafe.zip");
  execFileSync(python,["-c","import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],'w');z.writestr('repo-main/skills/one/SKILL.md','hello');i=zipfile.ZipInfo('repo-main/skills/one/scripts/run.sh');i.external_attr=0o100755<<16;z.writestr(i,'script');z.writestr('repo-main/skills/two/SKILL.md','two');z.close();z=zipfile.ZipFile(sys.argv[2],'w');z.writestr('../escape/SKILL.md','bad');z.close()",zip,bad]);
  const script=path.resolve("src/skill_archive.py");const run=(...args)=>execFileSync(python,[script,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"],env:{...process.env,PYTHONUTF8:"1"}});
  assert.deepEqual(JSON.parse(run("list",zip,"github")),["skills/one","skills/two"]);
  const target=path.join(root,"selected");run("extract",zip,"github","skills/one",target);
  assert.deepEqual((await fs.readdir(target)).sort(),["SKILL.md","scripts"]);
  if(process.platform!=="win32")assert.ok((await fs.stat(path.join(target,"scripts/run.sh"))).mode&0o100);
  assert.throws(()=>run("list",bad,"zip"),/越界/);
});
