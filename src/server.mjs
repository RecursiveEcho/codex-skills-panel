import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { codexRequest } from "./codex.mjs";
import { assignSkill, codexCatalog, directory, importPersonalSkill, managePersonalSkill, readSkill, scan } from "./skills.mjs";
import { createTranslations } from "./translations.mjs";
import { stringsFor } from "./chinese-text.mjs";
import { codexLibraryPage } from "./library-view.mjs";
import { createRecommendationService, recommendationCandidates } from "./recommendations.mjs";
import { createRemoteImporter, isRemoteSource } from "./remote-import.mjs";

const uri = "ui://skills-panel/project-skills.html";
const mimeType = "text/html;profile=mcp-app";
const server = new McpServer({ name: "skills-panel", title: "管理 Skills", version: "0.8.0" });
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const appOnly = { ui: { visibility: ["app"] }, "openai/widgetAccessible": true };
const location = { project:z.string(), contextId:z.string().optional() };
const place = z.enum(["main","workspace"]).default("main");
const selection = { ...location, file:z.string().min(1), group:z.enum(["personal","project","inherited","plugin","system","parked","trash"]) };
const response = (data, label) => ({ content: [{ type: "text", text: label }], structuredContent: data });
let translations;
function chinese() {
  return translations ??= createTranslations({ script: path.join(path.dirname(process.argv[1]), "translate.py") });
}
const catalogResult = (data, label) => {
  const catalog=codexCatalog(data);
  return response(catalog.loadError ? catalog : chinese().catalog(catalog),label);
};
const importer=createRemoteImporter(path.join(path.dirname(process.argv[1]),"skill_archive.py"));
const recommendations=createRecommendationService();
process.stdin.once("end",()=>{importer.close().catch(()=>{});translations?.close();});
const threadOf=extra=>extra._meta?.thread_id || extra._meta?.threadId || "";
async function checkContext(args,extra,requireFolder=false){
  const id=threadOf(extra);
  if(args.contextId && args.contextId!==id)throw Error("当前聊天已切换，请在新文件夹重新操作。");
  if(id || server.server.getClientCapabilities()?.roots) {
    const actual=await initialProject(extra);
    if(actual!==args.project)throw Error("当前聊天文件夹已切换，请在新文件夹重新操作。");
    if(requireFolder && !actual)throw Error("当前聊天没有关联本地项目。");
  }else if(requireFolder)throw Error("当前聊天没有关联本地项目。");
}

async function initialProject(extra) {
  const id = threadOf(extra);
  if (typeof id === "string" && id) {
    try {
      const { thread } = await codexRequest("thread/read", { threadId: id, includeTurns: false });
      if (thread?.cwd) return await directory(thread.cwd);
    } catch (error) {
      if (!error.message.startsWith("thread not loaded:") && !error.message.startsWith("找不到文件夹：")) throw error;
    }
  }
  if (server.server.getClientCapabilities()?.roots) {
    const { roots } = await server.server.listRoots({}, { timeout: 2500 });
    if (roots.length === 1 && roots[0].uri.startsWith("file:")) {
      try { return await directory(fileURLToPath(roots[0].uri)); }
      catch (error) { if (!error.message.startsWith("找不到文件夹：")) throw error; }
    }
  }
  return "";
}

async function openPanel(_args, extra) {
  let project = "";
  try { project = await initialProject(extra); }
  catch (error) {
    return catalogResult({project,skills:[],warnings:[],canAssign:false,contextId:threadOf(extra),
      loadError:"未能读取当前对话目录，请刷新后重试。\n" + error.message}, "读取当前对话目录失败");
  }
  try {
    const data=await scan(project);
    return catalogResult({...data,contextId:threadOf(extra),
      notice:project ? "" : "暂未读取到当前对话的文件夹，仍可管理主 Agent 的个人技能。"},
    project ? "当前聊天文件夹："+project : "暂未读取到当前对话文件夹");
  } catch (error) {
    return catalogResult({project,skills:[],warnings:[],canAssign:false,contextId:threadOf(extra),
      loadError:"无法读取 Codex 技能，请刷新后重试。\n" + error.message}, "读取技能失败");
  }

}

server.registerTool("open_skills_panel", {
  title: "管理 Skills", description: "在当前对话侧栏打开项目技能列表和完整 SKILL.md。", inputSchema: {},
  annotations: { ...readOnly, title: "管理 Skills" },
  _meta: { ui: { resourceUri: uri }, "openai/ui": { entrypoints: [{ type: "thread" }] }, "openai/widgetAccessible": true }
}, openPanel);
server.registerTool("skills_context", {
  title: "读取当前项目", inputSchema: {}, annotations: readOnly, _meta: appOnly
}, openPanel);
server.registerTool("list_project_skills", {
  title: "扫描项目技能", inputSchema: location, annotations: readOnly, _meta: appOnly
}, async (args,extra) => {await checkContext(args,extra);return catalogResult(await scan(args.project),"已更新 Codex 技能");});
server.registerTool("read_project_skill", {
  title: "阅读 SKILL.md", inputSchema: {...selection,purposeOnly:z.boolean().optional()}, annotations: readOnly, _meta: appOnly
}, async (args,extra) => {
  await checkContext(args,extra);
  const doc=await readSkill({...args,codexOnly:true});
  const purpose=chinese().purposes.warm([doc],true);
  if(args.purposeOnly){
    const {zhName,zhDescription,hasPurpose}=chinese().labels(doc);
    return response({zhName,zhDescription,hasPurpose,purpose},"已读取中文用途");
  }
  return response({...chinese().document(doc),purpose}, "已读取技能和中文阅读视图");
});
// Keep the tool identifier for panels opened before the catalog was scoped to Codex.
server.registerTool("list_machine_skills", {
  title:"搜索 Codex 技能",inputSchema:{...location,place,query:z.string().optional(),category:z.string().optional(),offset:z.number().int().nonnegative().optional(),
    skillId:z.string().optional(),candidates:z.boolean().optional(),refresh:z.boolean().optional()},
  annotations:readOnly,_meta:appOnly
}, async (args,extra)=>{
  await checkContext(args,extra);
  const catalog=codexCatalog(await scan(args.project));
  if(catalog.loadError)throw Error(catalog.loadError);
  const result=codexLibraryPage(catalog.skills,args,chinese().labels);
  if(result.skills){
    result.chinese=chinese().purposes.warm(result.skills,true);
    chinese().request(result.skills.filter(r=>!r.hasPurpose).flatMap(stringsFor),false).catch(()=>{});
  }
  return response(result,"已读取所选位置的技能");
});
server.registerTool("recommend_project_skills", {
  title:"推荐当前文件夹适用的技能", inputSchema:{...location,refresh:z.boolean().optional()}, annotations:readOnly, _meta:appOnly
}, async (args,extra) => {
  await checkContext(args,extra,true);
  const catalog=codexCatalog(await scan(args.project));
  if(catalog.loadError)throw Error(catalog.loadError);
  const result=await recommendations.recommend({project:catalog.project,skills:catalog.skills,threadId:threadOf(extra),refresh:args.refresh});
  await checkContext(args,extra,true);
  const latest=codexCatalog(await scan(args.project));
  if(latest.loadError)throw Error(latest.loadError);
  const available=new Map(recommendationCandidates(latest.skills).map(row=>[row.file,row]));
  result.skills=result.skills.filter(row=>available.has(row.file)).map(row=>chinese().labels({...available.get(row.file),
    reason:row.reason,evidence:row.evidence,evidenceFile:row.evidenceFile}));
  return response(result,"已分析当前文件夹的技能推荐");
});
server.registerTool("translate_skill_text", {
  title: "在本机翻译技能说明", inputSchema: { texts: z.array(z.string()).min(1).max(64) },
  annotations: readOnly, _meta: appOnly
}, async ({ texts }) => response({ values: await chinese().request(texts) }, "已读取中文译文"));
server.registerTool("set_project_skill", {
  title: "管理工作区技能",
  description: "复制一份独立技能到当前工作区，或移出、恢复工作区技能。",
  inputSchema: { ...selection, action: z.enum(["add", "remove"]) }, _meta: appOnly,
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
}, async (args,extra) => {
  await checkContext(args,extra,true);
  return catalogResult(await assignSkill({...args,codexOnly:true,beforeWrite:()=>checkContext(args,extra,true)}),"已更新工作区技能");
});
// Some hosts do not forward MCP cancellation. An explicit ticket also lets the
// panel release a finished download while it is waiting for a skill choice.
const downloads=new Map();
server.registerTool("cancel_skill_import", {
  title:"取消技能下载",inputSchema:{ticket:z.string().min(1)},_meta:appOnly,
  annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}
},async ({ticket})=>{
  downloads.get(ticket)?.abort();
  await importer.discard(ticket);
  return response({cancelled:true},"已取消导入");
});
server.registerTool("import_personal_skill", {
  title:"导入技能",description:"从本地或公开 GitHub 仓库、HTTPS 链接导入技能。",
  inputSchema:{...location,place,source:z.string().min(1),prepare:z.string().min(1).optional(),ticket:z.string().optional(),choice:z.string().optional()}, _meta:appOnly,
  annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:true}
},async (args,extra)=>{
  const controller=args.prepare && new AbortController();
  if(controller)downloads.set(args.prepare,controller);
  try {
    const workspace=args.place==="workspace";
    const beforeWrite=()=>checkContext(args,extra,workspace);
    await beforeWrite();
    const signal=controller?AbortSignal.any([controller.signal,extra.signal]):extra.signal;
    const install=async source=>catalogResult(await importPersonalSkill({...args,source,signal,beforeWrite}),workspace?"已导入工作区":"已导入主 Agent");
    if(!isRemoteSource(args.source))return controller ? response({local:true},"本地技能无需下载") : install(args.source);
    const current=await scan(args.project);
    if(current.loadError)throw Error(current.loadError);
    signal.throwIfAborted();
    const result=await importer.use(args,install,signal);
    return result.choices?response(result,"已读取可导入的技能"):result;
  } finally {
    if(controller)downloads.delete(args.prepare);
  }
});
server.registerTool("manage_personal_skill", {
  title: "删除或恢复个人技能", description: "把个人技能库中的条目移至可恢复的回收站，或恢复到原来的位置。",
  inputSchema: { ...selection, action: z.enum(["trash", "restore"]) }, _meta: appOnly,
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
}, async (args,extra) => {
  await checkContext(args,extra);
  return catalogResult(await managePersonalSkill({...args,codexOnly:true}),"已更新技能库");
});
server.registerTool("choose_skill_folder", {
  title: "选择要导入的技能文件夹", inputSchema: {}, annotations: readOnly, _meta: appOnly
}, async () => {
  let stdout;
  if (process.platform === "win32") {
    const script = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "选择直接包含 SKILL.md 的文件夹"; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }';
    ({ stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-STA", "-Command", script], { windowsHide: true }));
  } else if (process.platform === "darwin") {
    const script = 'try\nreturn POSIX path of (choose folder with prompt "选择直接包含 SKILL.md 的文件夹")\non error number -128\nreturn ""\nend try';
    ({ stdout } = await promisify(execFile)("/usr/bin/osascript", ["-e", script]));
  } else throw new Error("请填写技能文件夹或 SKILL.md 的路径。");
  return response({ path: stdout.trimEnd() }, "已关闭文件夹选择器");
});
const panelPath = path.join(path.dirname(process.argv[1]), "panel.html");
let panelHtml;
// Load before connecting so a running server survives an update removing its files.
// If startup has no panel, keep the tools available and report the error when it is requested.
const panelReady = fs.readFile(panelPath, "utf8").then(text => { panelHtml = text; }, () => {});
const readPanel = async requested => ({
  contents: [{ uri: requested.href, mimeType, text: (panelHtml ??= await fs.readFile(panelPath, "utf8")),
    _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } } }]
});
server.registerResource("项目技能面板", uri, { mimeType }, readPanel);
server.registerResource("旧版本项目技能面板", new ResourceTemplate("ui://skills-panel/project-skills-v{version}.html", { list: undefined }),
  { mimeType }, readPanel);
panelReady.then(() => server.connect(new StdioServerTransport())).catch(error => { console.error(error.message); process.exitCode = 1; });
