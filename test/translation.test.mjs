import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { bodyTexts, markdown, needsChinese, stringsFor } from "../src/chinese-text.mjs";
import { createTranslations } from "../src/translations.mjs";

test("reading translates Markdown prose and image descriptions, preserving code and link destinations", () => {
  const body = "# Getting started\n\nRead the [release notes](https://example.org/releases) before running `npm test`.\n\n![A small green bird](./bird.png)\n\n```sh\nprintf 'Do not translate this command'\n```\n\n保留中文说明。";
  const units = [];
  const html = markdown.render(body, { units });
  assert.deepEqual(new Set(units.map(x=>x.trim())), new Set(bodyTexts(body)));
  assert.ok(units.includes("Getting started"));
  assert.ok(units.includes("A small green bird"));
  assert.ok(!units.some(x=>/https:|bird\.png|npm test|printf|保留中文/.test(x)));
  assert.match(html, /<code>npm test<\/code>/);
  assert.match(html, /href="https:\/\/example.org\/releases"/);
  assert.match(html, /Do not translate this command/);
  assert.ok(!needsChinese("使用 Codex CLI 打开 SKILL.md。"));
  assert.ok(needsChinese("PREREQUISITES"));
  assert.ok(!needsChinese("SDK"));
  assert.ok(!needsChinese("CodeGraph"));
  assert.ok(!bodyTexts("# CodeGraph\n\nOpen the report.").includes("CodeGraph"));
  assert.ok(!needsChinese("PROJECT_DIR"));
  assert.ok(needsChinese("安装完成。 Then open the project settings."));
});

test("new and externally updated English skills get their own translations; cache survives reopening", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-zh-test-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const folder=path.join(root,"new-capability"), dataDir=path.join(root,"display-cache");
  await fs.mkdir(folder);
  const file=path.join(folder,"SKILL.md");
  const front="---\nname: new-capability\ndescription: Create a report.\n---\n";
  let raw=front+"# Make a list\n\n`git status`\n";
  await fs.writeFile(file,raw);
  const row={name:"new-capability",description:"Create a report.",file,group:"personal"};
  const inputs=[];
  const runBatch=async texts=>{ inputs.push(...texts); return texts.map(s=>"中文："+s); };
  let service=createTranslations({dataDir,runBatch});
  await Promise.all([service.request(stringsFor(row)),service.warmBody(row)]);
  assert.equal(await fs.readFile(file,"utf8"),raw);
  assert.equal(service.lookup("Make a list"),"中文：Make a list");
  assert.equal(service.lookup("Create a report."),"中文：Create a report.");
  assert.ok(!inputs.includes("git status"));
  // Outside the panel, replace the original instructions without changing its identifier.
  raw=front+"# Make a chart\n";
  await fs.writeFile(file,raw); await service.warmBody(row);
  assert.equal(service.lookup("Make a chart"),"中文：Make a chart");
  assert.equal(await fs.readFile(file,"utf8"),raw);
  service.close();
  service=createTranslations({dataDir,runBatch:async()=>{throw Error("unexpected repeated translation");}});
  try { assert.deepEqual(await service.request(["Make a chart","Make a list"]),["中文：Make a chart","中文：Make a list"]); }
  finally { service.close(); }
});

test("plain Chinese purposes are specific to the description at each location, and new English imports are explained automatically",async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),"skills-purpose-test-"));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const a={name:"research",description:"Gather interview notes.",file:"first",group:"personal"},
    b={...a,file:"second",description:"Trace the source of a claim."};
  const generated=[];
  const responses=["整理访谈笔记","查一条说法的出处","列出没有出处的说法"];
  const service=createTranslations({dataDir,purposeWorker:{async run(rows){
    generated.push(...rows);const title=responses[generated.length-1];return [{title,purpose:title+"。"}];
  },close(){}}});
  const changed={...a,description:"List claims that have no source."};
  service.purposes.warm([a,b,a]);
  await Promise.all([a,b].map(r=>service.purposes.request(r)));
  assert.equal(service.labels(a).zhName,responses[0]);assert.equal(service.labels(b).zhName,responses[1]);
  assert.ok(!service.labels(changed).hasPurpose);await service.purposes.request(changed);
  assert.equal(service.labels(changed).zhDescription,responses[2]+"。");assert.equal(generated.length,3);
  service.close();
  const reopened=createTranslations({dataDir});
  try {
    assert.equal(reopened.labels(a).zhDescription,responses[0]+"。");
    assert.equal(reopened.labels(b).zhDescription,responses[1]+"。");
    assert.equal(reopened.labels(changed).zhDescription,responses[2]+"。");
  } finally { reopened.close(); }
});
