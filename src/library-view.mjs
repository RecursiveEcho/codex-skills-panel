import path from "node:path";
import { skillOrigin } from "./chinese-text.mjs";

const providers = new Map(Object.entries({ ".codex":"Codex", ".claude":"Claude", ".cursor":"Cursor", ".agents":"共享技能", ".gemini":"Gemini", ".dsh":"DeepSeek Harness", ".workbuddy":"WorkBuddy", ".openclaw":"OpenClaw", ".openyida":"宜搭", ".vscode":"VS Code" }));
const order = ["personal", "project", "inherited", "library", "plugin", "system", "machine", "parked"];
export const skillId = name => name.trim().normalize("NFC").toLowerCase();

export function archiveReason(file, group) {
  // Exclude the skill's own directory name: backup-restore can be an active skill.
  const parent = path.dirname(path.dirname(file));
  const parts = parent.toLowerCase().split("/");
  if (parts.some(s=>/(?:^|[._ -])(?:backups?|archives?|snapshots?|bak)(?:$|[-_. ](?:v?\d.*|old|copy|before[-_].*|backupdb)$)/.test(s) || /(?:备份|归档)(?:$|[-_ （(]?\d)/.test(s) || s.includes(".superseded-"))) return "备份";
  if (/^\/(?:private\/)?(?:tmp|var\/(?:tmp|folders))\//.test(parent + "/") || parts.some(s=>["tmp",".tmp",".temp"].includes(s))) return "临时文件";
  // Codex reports the installed version of a plugin inside its own cache.
  if (group === "plugin" && /\/plugins\/cache\//.test(file)) return "";
  if (parts.some(s=>/^(?:\.?caches?|_cacache|_npx|\.npm|\.pnpm-store)$/.test(s) || /(?:^|[-_.])caches?(?:$|[-_.]v?\d)/.test(s) || /缓存(?:$|[-_ ]?\d)/.test(s))) return "缓存";
  return "";
}
function provider(row) {
  if (row.group === "project") return "当前文件夹";
  if (row.group === "plugin") return "Codex 插件";
  if (row.group === "system") return "Codex 内置";
  for (const part of row.file.split("/")) if (providers.has(part)) return providers.get(part);
  if (row.file.includes("/node_modules/")) return "npm 软件包";
  return row.file.startsWith("/Volumes/") ? "外接磁盘" : "本机文件夹";
}
function priority(row) {
  if (row.missing) return 30;
  if (row.archived) return 20;
  return order.indexOf(row.group);
}

export function libraryPage(disk, catalog, options, labels) {
  const locations = new Map(), manifests = new Map();
  for (const row of disk) {
    for (const file of new Set([row.file, row.realFile, ...(row.aliases || [])].filter(Boolean))) {
      manifests.set(file, row.name);
      locations.set(file, {...row, file, aliases:undefined, source:path.dirname(file), removable:file===row.file && row.removable});
    }
  }
  const linkedTargets = new Set();
  for (const row of catalog) {
    if (row.group === "trash") continue;
    if (row.linked && row.realFile) linkedTargets.add(row.realFile);
    const prior = locations.get(row.file);
    if (prior && prior.group !== "machine" && priority(prior) <= priority(row)) continue;
    locations.set(row.file, {...prior, ...row, aliases:undefined, realFile:row.realFile || prior?.realFile || row.file});
  }
  for (const row of locations.values()) {
    if (row.group === "machine" && linkedTargets.has(row.file)) row.removable = false;
    row.manifestName = row.manifestName || manifests.get(row.file) || manifests.get(row.realFile) || row.name;
    row.archived = archiveReason(row.file, row.group);
    row.provider = provider(row);
  }
  return groupedPage(locations.values(),options,labels);
}

export function codexLibraryPage(catalog, options={}, labels) {
  const locations=new Map();
  for(const row of catalog){
    if(!row.registered || row.missing)continue;
    const workspace = row.group==="project" || row.group==="inherited";
    if(workspace !== (options.place==="workspace"))continue;
    if(options.candidates && row.group!=="personal")continue;
    if(options.skillId && options.category && skillOrigin(row)!==options.category)continue;
    const prior=locations.get(row.file);
    if(prior && priority(prior)<=priority(row))continue;
    const source={project:"当前文件夹",inherited:"上级项目",plugin:"Codex 插件",system:row.scope==="admin"?"管理员配置":"Codex 内置"}[row.group] ||
      (row.file.replace(/\\/g,"/").includes("/.agents/skills/")?"共享技能":"Codex");
    locations.set(row.file,{...row,manifestName:row.manifestName || row.name,provider:source});
  }
  return groupedPage(locations.values(),options,labels,true);
}

function groupedPage(locations, {query="",offset=0,includeArchived=false,skillId:requested,candidates=false,category=""}={}, labels=row=>row, separateOrigins=false) {
  const groups=new Map();
  for(const row of locations){
    const id=skillId(row.manifestName);
    if(requested && id!==requested)continue;
    const key=separateOrigins ? skillOrigin(row)+"\0"+id : id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const cmp = (a,b)=>priority(a)-priority(b) || a.file.localeCompare(b.file);
  if (requested) return {locations:[...groups.values()].flat().sort(cmp).map(labels)};
  const needle = query.trim().toLowerCase(), matches = [], sourceCounts = {};
  let total = 0, bundledOnly = 0, disabled = 0;
  for (const all of groups.values()) {
    const visible = all.filter(r=>(includeArchived || !r.archived) && (!candidates || ["personal","library","machine"].includes(r.group) && !r.missing)).sort(cmp);
    if (!visible.length) continue;
    total++;
    if(visible.every(r=>r.enabled===false))disabled++;
    if(visible.every(r=>r.group==="machine" && /\/(?:node_modules|plugins\/marketplaces)\//.test(r.file)))bundledOnly++;
    const rep=visible[0], id=skillId(rep.manifestName);
    const source=skillOrigin(rep);
    sourceCounts[source]=(sourceCounts[source] || 0)+1;
    if(category && source!==category)continue;
    if (needle && !visible.some(r=>{
      if ([id,r.name,r.description,r.file,r.provider,r.author,skillOrigin(r)].some(s=>s?.toLowerCase().includes(needle))) return true;
      if (!/\p{Script=Han}/u.test(needle)) return false;
      const zh = labels(r);
      return [zh.zhName,zh.zhDescription].some(s=>s?.toLowerCase().includes(needle));
    })) continue;
    matches.push({...rep,skillId:id,locationCount:visible.length,enabled:visible.some(r=>r.enabled===true)?true:rep.enabled,hasDelete:visible.some(r=>r.group==="personal" && r.root || r.group==="machine" && r.removable)});
  }
  matches.sort((a,b)=>Number(b.skillId===needle)-Number(a.skillId===needle) || priority(a)-priority(b) || a.skillId.localeCompare(b.skillId));
  const start = matches.length ? Math.min(offset,Math.floor((matches.length-1)/40)*40) : 0;
  return {skills:matches.slice(start,start+40).map(labels),sourceCounts,total,bundledOnly,disabled,matched:matches.length,offset:start};
}
