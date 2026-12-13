import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRecommendationService, matchRecommendations, projectIntroduction, recommendationCandidates } from "../src/recommendations.mjs";

const row = (name, extra = {}) => ({ name, manifestName:name, file:`/home/fixture/skills/${name}/SKILL.md`,
  group:"personal", registered:true, enabled:true, description:`适用于 ${name} 的任务。`, ...extra });

test("recommendation candidates include later pages and only individually enabled, addable locations", () => {
  const rows=Array.from({length:48},(_,i)=>row(`skill-${String(i).padStart(2,"0")}`));
  rows.push(row("duplicate",{file:"/disabled/duplicate/SKILL.md",enabled:false}),
    row("duplicate",{file:"/enabled/duplicate/SKILL.md"}),
    row("present"),row("present",{file:"/project/present/SKILL.md",group:"project"}),
    row("inherited"),row("inherited",{file:"/parent/inherited/SKILL.md",group:"inherited"}),
    row("parked"),row("parked",{file:"/project/parked/SKILL.md",group:"parked"}),
    row("assigned",{assigned:true}),row("conflict",{conflict:true}),row("disabled",{enabled:false}),
    row("missing",{missing:true}),row("unregistered",{registered:false}));
  const candidates=recommendationCandidates(rows);
  assert.equal(candidates.length,49);
  assert.ok(candidates.some(item=>item.name==="skill-47"));
  assert.equal(candidates.find(item=>item.name==="duplicate").file,"/enabled/duplicate/SKILL.md");
  for(const name of ["present","inherited","parked","assigned","conflict","disabled","missing","unregistered"])
    assert.ok(!candidates.some(item=>item.name===name),name);
});

test("recommendations require a real candidate and a quotation from the project", () => {
  const candidates=recommendationCandidates([row("useful"),row("other")]);
  const documents=[{file:"AGENTS.md",text:"这个项目需要分析多文件的调用关系。"}];
  const found=matchRecommendations([
    {name:"not-installed",reason:"不应出现",evidence:"这个项目需要分析"},
    {name:"other",reason:"依据是编造的",evidence:"项目使用不存在的技术"},
    {name:"useful",reason:"可以辅助分析调用关系",evidence:"分析多文件的调用关系"},
    {name:"useful",reason:"重复",evidence:"分析多文件的调用关系"}
  ],candidates,documents);
  assert.equal(found.length,1);
  assert.equal(found[0].name,"useful");
  assert.equal(found[0].evidenceFile,"AGENTS.md");
});

test("recommendations use current project documents and chat model, deduplicate requests, and refresh when inputs change", async t => {
  const project=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"skills-recommend-")));
  t.after(()=>fs.rm(project,{recursive:true,force:true}));
  const doc=path.join(project,"AGENTS.md");
  await fs.writeFile(doc,"项目需要检查多文件的调用关系。");
  await fs.writeFile(path.join(project,"private-notes.txt"),"不应提交给模型的其他内容");
  let calls=0,model="current-model";
  const service=createRecommendationService({
    readThread:async()=>({thread:{model,modelProvider:"openai"}}),
    runModel:async ({prompt,model:used})=>{
      calls++;
      assert.equal(used,model);
      assert.doesNotMatch(prompt,/不应提交给模型的其他内容/);
      return [{name:"useful",reason:"适合检查调用关系",evidence:"检查多文件的调用关系"}];
    }
  });
  const args={project,skills:[row("useful")],threadId:"thread-a"};
  const [first,second]=await Promise.all([service.recommend(args),service.recommend(args)]);
  assert.equal(calls,1);assert.equal(first.skills[0].name,"useful");assert.equal(second.skills.length,1);
  await service.recommend(args);assert.equal(calls,1);
  await service.recommend({...args,refresh:true});assert.equal(calls,2);
  model="another-model";await service.recommend(args);assert.equal(calls,3);
  await fs.appendFile(doc,"\n项目也需要保持记录。");await service.recommend(args);assert.equal(calls,4);
  assert.deepEqual((await projectIntroduction(project)).map(item=>item.file),["AGENTS.md"]);
  await fs.unlink(doc);
  assert.match((await service.recommend(args)).notice,/缺少可用的项目说明/);
  assert.equal(calls,4);
});

test("an undocumented folder exposes only common markers and file types as project context", async t => {
  const project=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"skills-recommend-markers-")));
  t.after(()=>fs.rm(project,{recursive:true,force:true}));
  await fs.writeFile(path.join(project,"package.json"),"不应读取这个文件的内容");
  await fs.writeFile(path.join(project,"private-invoice.xlsx"),"私有表格内容");
  await fs.writeFile(path.join(project,"sensitive-name.txt"),"私有文本内容");
  const intro=await projectIntroduction(project);
  assert.equal(intro.length,1);assert.match(intro[0].text,/package\.json/);assert.match(intro[0].text,/\.xlsx/);
  assert.doesNotMatch(JSON.stringify(intro),/private-invoice|sensitive-name|私有|不应读取/);
});
