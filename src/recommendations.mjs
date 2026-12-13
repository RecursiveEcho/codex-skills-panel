import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { codexRecommendations, codexRequest } from "./codex.mjs";
import { codexLibraryPage, skillId } from "./library-view.mjs";

export function recommendationCandidates(skills) {
  const present = new Set(skills.filter(row => ["project", "inherited", "parked"].includes(row.group))
    .map(row => skillId(row.manifestName || row.name)));
  const eligible = skills.filter(row => row.group === "personal" && row.registered && row.enabled !== false &&
    !row.missing && !row.assigned && !row.conflict && !row.parked && !present.has(skillId(row.manifestName || row.name)));
  const result = [];
  for (let offset = 0;; offset += 40) {
    const page = codexLibraryPage(eligible, { candidates:true, offset });
    result.push(...page.skills);
    if (offset + 40 >= page.matched) return result;
  }
}

export async function projectIntroduction(project) {
  const documents = [];
  for (const name of ["AGENTS.md", "README.md", "README"]) {
    const file = path.join(project, name);
    let actual;
    try { actual = await fs.realpath(file); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    const relative = path.relative(project, actual);
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) continue;
    const text = (await fs.readFile(actual, "utf8")).slice(0, 5000).trim();
    if (text) documents.push({ file:name, text });
  }
  const entries=await fs.readdir(project,{withFileTypes:true});
  const files=new Set(["package.json","pyproject.toml","requirements.txt","pom.xml","build.gradle","go.mod","Cargo.toml"]);
  const folders=new Set(["src","app","pages","components","tests","docs"]);
  const extensions=new Set([".docx",".xlsx",".csv",".pptx",".pdf",".java",".py",".js",".ts",".tsx",".vue",".html",".css"]);
  const present=entries.filter(entry=>entry.isFile() && files.has(entry.name) || entry.isDirectory() && folders.has(entry.name)).map(entry=>entry.name).sort();
  const types=[...new Set(entries.filter(entry=>entry.isFile()).map(entry=>path.extname(entry.name).toLowerCase())
    .filter(ext=>extensions.has(ext)))].sort();
  const parts=[present.length && "常见项目标识："+present.join("、"),types.length && "根目录文件类型："+types.join("、")].filter(Boolean);
  if(parts.length)documents.push({file:"文件夹概况",text:parts.join("；")});
  return documents;
}

export function matchRecommendations(output, candidates, documents) {
  if (!Array.isArray(output)) throw new Error("Codex 返回的推荐格式不正确。");
  const byId = new Map(candidates.map(row => [row.skillId, row]));
  const selected = new Set(), result = [];
  for (const item of output) {
    if (typeof item?.name !== "string" || typeof item.reason !== "string" || typeof item.evidence !== "string") continue;
    const id = skillId(item.name), row = byId.get(id), reason = item.reason.trim(), evidence = item.evidence.trim();
    const source = documents.find(doc => evidence.length >= 6 && doc.text.includes(evidence));
    if (!row || selected.has(id) || !reason || !source) continue;
    selected.add(id);
    result.push({ ...row, reason, evidence, evidenceFile:source.file });
    if (result.length === 3) break;
  }
  return result;
}

export function createRecommendationService({ readThread = codexRequest, runModel = codexRecommendations } = {}) {
  const cache = new Map();
  return {
    async recommend({ project, skills, threadId, refresh = false }) {
      const [documents, candidates] = await Promise.all([projectIntroduction(project), Promise.resolve(recommendationCandidates(skills))]);
      if (!documents.length) return { skills:[], notice:"当前文件夹缺少可用的项目说明和常见文件类型，暂时无法判断推荐。" };
      if (!candidates.length) return { skills:[], notice:"当前没有可添加的技能。" };
      if (!threadId) throw new Error("当前聊天没有提供模型信息，暂时无法生成推荐。");
      const { thread } = await readThread("thread/read", { threadId, includeTurns:false });
      if (!thread.model || !thread.modelProvider) throw new Error("未能读取当前聊天使用的模型，暂时无法生成推荐。");
      const input = { project:path.basename(project), documents,
        candidates:candidates.map(row => ({ name:row.skillId, description:row.description.slice(0, 900) })) };
      const key = createHash("sha256").update(JSON.stringify([threadId, thread.model, thread.modelProvider, input])).digest("hex");
      if (refresh) cache.delete(key);
      if (!cache.has(key)) {
        const job = runModel({ model:thread.model, modelProvider:thread.modelProvider, prompt:JSON.stringify(input) });
        cache.set(key, job);
        job.catch(() => { if (cache.get(key) === job) cache.delete(key); });
        if (cache.size > 20) cache.delete(cache.keys().next().value);
      }
      const output = await cache.get(key);
      return { skills:matchRecommendations(output, candidates, documents), notice:"" };
    }
  };
}
