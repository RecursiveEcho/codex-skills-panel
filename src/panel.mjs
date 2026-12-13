import { App } from "@modelcontextprotocol/ext-apps";
import { knownTitle, markdown, needsChinese, skillOrigin, stringsFor, titleSource } from "./chinese-text.mjs";

const app = new App({ name: "管理 Skills", version: "0.8.0" }, {});
const el = id => document.getElementById(id);
const labels = { project: "本工作区", parked: "已移出工作区", inherited: "上级目录", broken:"来源失效", trash: "回收站" };
const order = { project:["project","parked","inherited"], candidates:["index"], library:["index","broken","trash"] };
const expanded = new Map();
const phrases = new Map();
let catalog, current, deleting, lastTrigger;
let view = "project", raw = false, pending = false, revision = 0, lastScan = 0;
let choosing=false, libraryPage, pageRequest=0, pageTimer, contextRequest=0, ticket="", connected=false, hostTimer;
let preparingImport;
let recommendations, recommendationRequest=0;

function message(text, error = false) {
  el("status").textContent = text;
  el("status").classList.toggle("error", error);
}
function node(tag, text, css) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (css) item.className = css;
  return item;
}
function unpack(result) {
  if (result.isError) throw new Error(result.content?.find(b => b.type === "text")?.text || "本地工具调用失败");
  if (!result.structuredContent) throw new Error("本地工具没有返回数据");
  return result.structuredContent;
}
async function call(name, args = {}, options) { return unpack(await app.callServerTool({ name, arguments: args }, options)); }
function location() { return { project: catalog.project, contextId: catalog.contextId }; }
function selection(row) { return { ...location(), file: row.file, group: row.group }; }
function projectName() { return catalog.project.split(/[\\/]/).filter(Boolean).pop() || catalog.project || "暂未读取到当前文件夹"; }
function titleOf(row) { return row.zhName || knownTitle(row.name) || phrases.get(titleSource(row.name)) || row.name; }
function descriptionOf(row) { return row.zhDescription || phrases.get(row.description?.trim()) || row.description || ""; }
function rememberLabels(row) {
  if(row.hasPurpose)return;
  if (row.zhName && !knownTitle(row.name)) phrases.set(titleSource(row.name), row.zhName);
  if (row.zhDescription && row.description) phrases.set(row.description.trim(), row.zhDescription);
}
async function fillChinese(texts, active, paint) {
  const missing = [...new Set(texts.map(s => s.trim()))].filter(s => needsChinese(s) && !phrases.has(s));
  let index = 0;
  while (index < missing.length && active()) {
    const batch = [];
    let chars = 0;
    while (index < missing.length && batch.length < 32 && chars < 3200) {
      const s = missing[index++]; batch.push(s); chars += s.length;
    }
    const { values } = await call("translate_skill_text", { texts: batch });
    batch.forEach((s,i) => phrases.set(s,values[i]));
    if (active()) paint(missing.length - index);
  }
}
function translateLabels(next) {
  next.skills.forEach(rememberLabels);
  const missing = next.skills.filter(r=>!r.hasPurpose && !r.missing).flatMap(stringsFor).filter(s => !phrases.has(s));
  el("list-language").textContent = missing.length ? "正在本机翻译技能说明…" : "";
  if (!missing.length) return;
  fillChinese(missing, () => catalog === next, remaining => {
    renderList(); el("list-language").textContent = remaining ? "正在本机翻译技能说明…" : "";
    if (current) { el("doc-title").textContent = titleOf(current); el("doc-description").textContent = descriptionOf(current); }
  }).catch(e => { if (catalog === next) el("list-language").textContent = "中文说明暂未完成，可查看原文。" + e.message; });
}

function applyCatalog(next) {
  const first=!catalog;
  const changed=catalog && (next.project!==catalog.project || next.contextId!==catalog.contextId);
  const recovered=catalog?.loadError && !next.loadError;
  if(first && !next.project && !next.loadError)view="library";
  if(changed || next.loadError){
    ++revision;closeConfirm();if(current)back();
    choosing=false;clearRecommendations();resetImport();el("import-form").hidden=true;el("query").value="";el("category").value="";libraryPage=undefined;++pageRequest;clearTimeout(pageTimer);
  }
  catalog = next;
  if(next.loadError)message("");
  el("warnings").textContent = [next.loadError, next.notice, ...(next.warnings || [])].filter(Boolean).join("\n");
  el("pick-source").hidden = !next.folderPicker;
  translateLabels(next);
  renderList();
  lastScan = Date.now();
  if(connected && (first || changed || recovered) && !next.loadError && usesLibrary())loadPage();
}
function action(label, row, handler, css = "", disabled = false) {
  const button = node("button", label, "action " + css);
  button.type = "button"; button.disabled = pending || disabled;
  button.setAttribute("aria-label", label + " " + row.name);
  button.onclick = handler;
  return button;
}
function usesLibrary(){return view==="library" || choosing;}
async function loadPage(offset=0, refresh=false){
  if(!catalog||catalog.loadError||!usesLibrary())return;
  const id=++pageRequest, query=el("query").value.trim(), category=el("category").value;
  clearTimeout(pageTimer);
  try{
    const page=await call("list_machine_skills",{...location(),place:"main",query,category,offset,refresh,candidates:choosing});
    if(id!==pageRequest||!usesLibrary())return;
    libraryPage={...page,query};
    if(!choosing && page.sourceCounts){
      const counts=page.sourceCounts;
      const options=["","个人安装","官方自带"];
      el("category").replaceChildren(...options.map(key=>{
        const option=node("option",key?key+" · "+(counts[key] || 0):"全部来源");
        option.value=key;return option;
      }));
      el("category").value=category;
    }
    page.skills.forEach(rememberLabels);
    renderList();
    fillChinese(page.skills.filter(r=>!r.hasPurpose && !r.missing).flatMap(stringsFor),()=>id===pageRequest,renderList).catch(e=>message(e.message,true));
    if(page.chinese?.pending) pageTimer=setTimeout(()=>loadPage(page.offset),4000);
  }catch(e){if(id===pageRequest)applyCatalog({...catalog,skills:[],canAssign:false,loadError:"读取 Codex 技能失败："+e.message});}
}
function clearRecommendations(){++recommendationRequest;recommendations=undefined;}
async function loadRecommendations(refresh=false){
  if(!catalog || catalog.loadError || !choosing || !catalog.canAssign)return;
  const id=++recommendationRequest, before=location();
  recommendations={loading:true,skills:[]};renderList();
  try{
    const result=await call("recommend_project_skills",{...before,refresh},{timeout:130000});
    if(id!==recommendationRequest || !choosing || before.project!==catalog.project || before.contextId!==catalog.contextId)return;
    recommendations=result;result.skills.forEach(rememberLabels);renderList();
    fillChinese(result.skills.filter(r=>!r.hasPurpose).flatMap(stringsFor),()=>id===recommendationRequest,renderList).catch(e=>message(e.message,true));
  }catch(e){if(id===recommendationRequest && choosing){recommendations={skills:[],error:e.message};renderList();}}
}
function actionsFor(row) {
  const box=node("div",undefined,"actions");
  if(view==="library"){
    if(row.group==="trash")box.append(action("恢复到主 Agent",row,()=>manage(row,"restore")));
    else if(row.skillId && row.hasDelete && row.locationCount>1)box.append(action("删除…",row,e=>openSkill(row,e.currentTarget),"danger"));
    else if(row.group==="personal" && row.root)box.append(action("删除",row,()=>askDelete(row),"danger"));
    return box;
  }
  if(row.group==="project")box.append(action("移出工作区",row,()=>assign(row,"remove")));
  else if(row.group==="parked")box.append(action("恢复到工作区",row,()=>assign(row,"add"),"",row.conflict||row.assigned||row.missing));
  else if(choosing && row.group==="personal"){
    const label=row.assigned?"已在工作区":row.conflict?"工作区已存在":row.parked?"同名技能可恢复":row.missing?"来源不可用":"复制到工作区";
    box.append(action(label,row,()=>assign(row,"add"),"add",!catalog.canAssign||label!=="复制到工作区"));
  }
  return box;
}
function originHint(row) {
  if(row.group==="plugin")return "由插件管理，不能单独删除。";
  if(row.group==="system")return row.scope==="admin"?"由管理员管理。":"由 Codex 管理，只能查看。";
  if(row.group==="inherited")return "来自上级目录，请在原文件夹管理。";
  if(row.group==="project")return row.linked?"移出工作区时会保留原文件。":"这份技能保存在当前工作区，移出后可以恢复。";
  if(row.group==="personal" && row.linked)return "移入回收站时，原文件会保留。";
  return "";
}
function originBadge(row) {
  const label=skillOrigin(row);
  const badge=node("span",label,"origin "+(label==="官方自带"?"official":"personal"));
  badge.title=originHint(row);
  return badge;
}
function renderRow(row,key){
  const item = node("li", undefined, "row");
  const readable = key!=="trash" && (!row.missing || key==="index");
  const info = node(readable ? "button" : "div", undefined, "inspect");
  const shownName = titleOf(row);
  const title = node("span", undefined, "row-title");
  title.append(node("strong", shownName));
  if(key!=="trash" && key!=="parked")title.append(originBadge(row));
  if (readable) {
    info.type = "button"; info.setAttribute("aria-label", "查看 " + shownName + " 详情" + (shownName !== row.name ? "（" + row.name + "）" : ""));
    info.setAttribute("aria-description", skillOrigin(row)+"。"+originHint(row));
    info.onclick = () => openSkill(row, info);
  }
  info.append(title);
  info.append(node("span", key === "recommend" ? "推荐理由："+row.reason : key === "trash" ? row.origin : row.missing ? "来源不可用" : descriptionOf(row), "blurb"));
  const meta = node("span",undefined,"row-meta");
  if (shownName !== row.name) meta.append(node("code", row.name, "source-name"));
  if (key==="index" && row.locationCount>1) meta.append(node("span", row.locationCount+" 个位置"));
  if (meta.childElementCount) info.append(meta);
  if(key==="recommend")info.append(node("span",row.evidenceFile+"："+row.evidence,"source-name"));
  if (row.enabled === false) info.append(node("span", "Codex 中已停用", "source-name"));
  if(key==="project" && !row.missing && !row.registered)info.append(node("span","Codex 尚未识别","source-name"));
  item.append(info);
  const actions = actionsFor(row);
  if (actions.childElementCount) {
    if(view==="library" && row.group!=="trash"){
      const button=actions.children[0];
      button.title=row.locationCount>1?"选择要删除的位置":"删除「"+shownName+"」";
      button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6.5h17M9 6.5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2.5M6 6.5l1 13A1.6 1.6 0 0 0 8.6 21h6.8a1.6 1.6 0 0 0 1.6-1.5l1-13M10 10.5v6.4m4-6.4v6.4"/></svg>';
    }
    item.append(actions);
  }
  return item;
}
function renderRecommendations(){
  const group=node("section",undefined,"group");
  group.append(node("h2","推荐用于这个文件夹"));
  group.append(node("p","根据文件夹说明、常见文件类型和技能说明，由当前 Codex 模型生成，会消耗 Codex 用量。","hint"));
  if(!recommendations || recommendations.loading){group.append(node("p","正在分析适合的技能…","empty"));return group;}
  if(recommendations.error){
    group.append(node("p","推荐暂不可用："+recommendations.error,"empty"));
    const retry=node("button","重新生成推荐");retry.type="button";retry.onclick=()=>loadRecommendations(true);group.append(retry);return group;
  }
  const rows=recommendations.skills.map(row=>{
    const live=catalog.skills.find(item=>item.file===row.file && item.group===row.group);
    return live && live.registered && live.enabled!==false && !live.missing && !live.assigned && !live.conflict && !live.parked
      ? {...row,...live,reason:row.reason,evidence:row.evidence,evidenceFile:row.evidenceFile} : null;
  }).filter(Boolean);
  if(!rows.length){group.append(node("p",recommendations.notice || (recommendations.skills.length ? "推荐的技能已添加或不可再添加。" : "暂时没有找到有明确依据的推荐。"),"empty"));return group;}
  const list=node("ul");for(const row of rows)list.append(renderRow(row,"recommend"));group.append(list);return group;
}
function renderList() {
  const libraryView = view === "library";
  el("project-tab").disabled=pending || !!catalog.loadError;el("library-tab").disabled=pending || !!catalog.loadError;
  el("project-tab").setAttribute("aria-pressed", String(!libraryView));
  el("library-tab").setAttribute("aria-pressed", String(libraryView));
  el("project-name").textContent=libraryView?"全局技能":projectName();
  el("project-path").textContent=libraryView?"":catalog.project;
  el("primary-label").textContent=libraryView?"导入技能":choosing?"完成":"添加技能";
  el("primary-icon").hidden=choosing;
  el("category").hidden=!libraryView || !!catalog.loadError;
  el("primary-action").disabled=pending || !!catalog.loadError || !libraryView && !catalog.canAssign;
  el("section-heading").textContent=choosing?"从主 Agent 复制独立副本":"";
  const destination=libraryView?catalog.importRoot:catalog.workspaceRoot;
  el("import-destination").textContent=destination?"保存到 "+destination:"";
  el("copy-action").hidden=libraryView;
  el("copy-action").disabled=pending;
  if(catalog.loadError){
    el("query").hidden=true;el("library-status").textContent="";el("list-language").textContent="";el("groups").replaceChildren();
    return;
  }
  el("query").hidden=false;
  const search=el("query").value.trim().toLocaleLowerCase();
  const ownRows=catalog.skills.filter(row=>[row.name,row.description,row.file,row.author,skillOrigin(row),titleOf(row),descriptionOf(row)].join(" ").toLocaleLowerCase().includes(search));
  const page=usesLibrary() && libraryPage?.query.toLocaleLowerCase()===search?libraryPage:null;
  const status=el("library-status");
  const notices=[];
  if(page?.chinese?.pending)notices.push("正在本机整理中文用途");
  if(page?.chinese?.error)notices.push("中文用途暂不可用");
  const count=page && (search || el("category").value?"找到 "+page.matched+" 个技能":"共 "+page.total+" 个技能"+(page.disabled?"，其中 "+page.disabled+" 个已停用":""));
  status.textContent=!usesLibrary()?"":!page?"正在读取 Codex 技能…":[count,...notices].join(" · ");
  const groups = [];
  if(choosing && !search && (!page || page.offset===0))groups.push(renderRecommendations());
  for (const key of order[libraryView?"library":choosing?"candidates":"project"]) {
    if(libraryView && key!=="index" && el("category").value)continue;
    const matches = key==="index" ? page?.skills || [] : ownRows.filter(row=>key==="broken"?row.group==="personal" && row.missing:row.group===key);
    const showEmpty = !search && (key === "project" && catalog.project || key === "trash");
    if (!matches.length && !showEmpty) continue;
    const collapsible = ["inherited","broken","trash"].includes(key);
    const group = node(collapsible ? "details" : "section", undefined, "group");
    if(key!=="index")group.append(node(collapsible ? "summary" : "h2", labels[key] + "  " + matches.length));
    else if(choosing && !search)group.append(node("h2","主 Agent 的个人技能"));
    if (collapsible) {
      const id = view + ":" + key;
      group.open = !!search || !!expanded.get(id);
      group.ontoggle = () => { if (group.isConnected && !el("query").value) expanded.set(id, group.open); };
    }
    const list = node("ul");
    for (const row of matches) list.append(renderRow(row,key));
    group.append(list);
    if(key==="index" && page.matched>40){
      const nav=node("div",undefined,"actions");
      for(const [text,offset] of [["上一页",page.offset-40],["下一页",page.offset+40]]){
        const button=node("button",text);button.type="button";button.disabled=offset<0||offset>=page.matched;
        button.onclick=()=>{loadPage(offset).then(()=>{el("query").scrollIntoView({block:"start"});});};nav.append(button);
      }
      nav.append(node("span",(page.offset+1)+"–"+(page.offset+matches.length)+" / "+page.matched,"hint"));group.append(nav);
    }
    if (!matches.length) group.append(node("p", key === "project" ? "点「添加技能」，直接导入到这个工作区。" : key === "trash" ? "回收站为空。" : "可从本机导入第一个技能。", "empty"));
    groups.push(group);
  }
  if ((search && !groups.length || page?.matched===0) && (!usesLibrary() || page)) groups.unshift(node("p", "没有匹配的技能。", "empty"));
  el("groups").replaceChildren(...groups);
}
function closeConfirm() { deleting = null; el("confirm-box").hidden = true; }
function switchView(next) {
  if (pending || !catalog) return;
  ++revision; ++pageRequest;clearTimeout(pageTimer);view=next;choosing=false;clearRecommendations();libraryPage=undefined;
  closeConfirm();resetImport();el("import-form").hidden=true;el("query").value="";el("category").value="";message("");renderList();if(usesLibrary())loadPage();
}
el("project-tab").onclick=()=>switchView("project");
el("library-tab").onclick=()=>switchView("library");
el("primary-action").onclick=()=>{
  if(!catalog||pending)return;
  if(choosing){switchView("project");return;}
  closeConfirm();message("");el("import-form").hidden=false;el("import-path").focus();
};
el("copy-action").onclick=()=>{
  if(view!=="project" || pending || !catalog.canAssign)return;
  resetImport();el("import-form").hidden=true;choosing=true;el("query").value="";
  renderList();loadPage();loadRecommendations();el("query").focus();
};
function discardDownload(){
  preparingImport?.abort();
  if(ticket)call("cancel_skill_import",{ticket}).catch(e=>message("清理临时下载失败："+e.message,true));
  ticket="";el("import-choices").hidden=true;el("import-choice").replaceChildren();
}
function resetImport(){discardDownload();el("import-path").value="";}
el("import-path").oninput=discardDownload;
el("cancel-import").onclick=()=>{resetImport();message("已取消导入。");el("import-form").hidden=true;el("primary-action").focus();};
el("pick-source").onclick = async () => {
  const field = el("import-path"); el("pick-source").disabled = true;
  try { const { path } = await call("choose_skill_folder"); if (path) { field.value=path; field.oninput(); } }
  catch (e) { message(e.message, true); } finally { el("pick-source").disabled = false; field.focus(); }
};
el("import-form").onsubmit = async e => {
  e.preventDefault();
  const source = el("import-path").value.trim();
  const args={...location(),source,place:view==="project"?"workspace":"main"};
  if(ticket){args.ticket=ticket;args.choice=el("import-choice").value;}
  if (await mutate("import_personal_skill", args, args.place==="workspace"?"已导入工作区 "+projectName()+"。":"已导入主 Agent。")) {
    resetImport();
    el("import-form").hidden = true; el("import-path").value = ""; el("query").value = ""; renderList();
  }
};
function askDelete(row) {
  if (pending) return;
  deleting = row; el("import-form").hidden = true;
  const shownName = titleOf(row);
  el("confirm-title").textContent = "删除「" + shownName + "」？" + (shownName !== row.name ? "（" + row.name + "）" : "");
  el("confirm-path").textContent = row.file.replace(/\/SKILL\.md$/, "");
  el("confirm-impact").textContent = row.linked ? "只移除主 Agent 中的入口，原文件会保留。" : "使用此目录的项目或助手将暂时失去这个技能。可在回收站恢复到原位置。";
  el("confirm-box").hidden = false; el("cancel-delete").focus(); el("confirm-box").scrollIntoView({block:"nearest"});
}
el("cancel-delete").onclick = () => { closeConfirm(); message("已取消删除。"); };
el("confirm-delete").onclick = () => { if (deleting) manage(deleting, "trash"); };

async function sync(silent=true){
  const id=++contextRequest;
  if(!silent)message("正在刷新…");
  try{
    const data=await call("skills_context");
    if(id!==contextRequest)return;
    const changed=!catalog||catalog.project!==data.project||catalog.contextId!==data.contextId;
    const recovered=catalog?.loadError && !data.loadError;
    if(changed || !pending && (JSON.stringify(catalog.skills)!==JSON.stringify(data.skills) || catalog.loadError!==data.loadError ||
      JSON.stringify(catalog.warnings)!==JSON.stringify(data.warnings)) || !silent)applyCatalog(data);
    lastScan=Date.now();if(changed||!silent||recovered)message("");
  }catch(e){if(id===contextRequest)applyCatalog({...catalog,project:catalog?.project || "",skills:[],warnings:[],canAssign:false,
    loadError:"无法读取 Codex 技能，请刷新后重试。\n"+e.message});}
}
async function importSkill(args) {
  if (!args.ticket) {
    // A host may not forward cancellation. Preparation alone cannot install a skill.
    preparingImport = new AbortController();
    const { signal } = preparingImport;
    ticket = crypto.getRandomValues(new Uint32Array(4)).join("-");
    message("正在读取技能，可取消…");
    const ready = await call("import_personal_skill", {...args,prepare:ticket}, {signal,timeout:120000});
    signal.throwIfAborted();
    if (!ready.local && ready.choices?.length !== 1) return ready;
    if (ready.ticket) args.ticket = ready.ticket;
  }
  ticket = "";
  preparingImport = undefined;
  el("cancel-import").disabled = true;
  message(args.place==="workspace"?"正在写入工作区…":"正在写入主 Agent…");
  return call("import_personal_skill", args);
}
async function mutate(tool, args, success) {
  if (pending) return false;
  const before=location();pending = true; ++revision; ++contextRequest; el("submit-import").disabled=true;el("confirm-delete").disabled = true; renderList(); message("正在更新…");
  const importing = tool === "import_personal_skill";
  if (importing) el("import-path").disabled = el("pick-source").disabled = el("import-choice").disabled = true;
  try {
    const next = await (importing ? importSkill(args) : call(tool, args));
    if(before.project!==catalog.project || before.contextId!==catalog.contextId)return false;
    if(next.choices){
      ticket=next.ticket;
      const select=el("import-choice");
      const choices=next.choices.map(p=>({p,slug:p.split("/").at(-1)}));
      const textFor=({p,slug})=>p==="."?"仓库根目录":(knownTitle(slug)||phrases.get(titleSource(slug))||slug)+" · "+p;
      select.replaceChildren(...choices.map(item=>new Option(textFor(item),item.p)));
      el("import-choices").hidden=false;select.disabled=false;select.focus();message("这个链接里有 "+choices.length+" 个技能，请选择要导入的一个。");
      fillChinese(choices.filter(({slug})=>!knownTitle(slug)).map(({slug})=>titleSource(slug)),()=>ticket===next.ticket,()=>{
        choices.forEach((item,i)=>{select.options[i].textContent=textFor(item);});
      }).catch(e=>{if(ticket===next.ticket)message("可按原目录名选择技能。"+e.message,true);});
      return false;
    }
    if(importing){el("category").value="";el("query").value="";}
    closeConfirm(); if(current)back();
    pending=false;applyCatalog({...next,contextId:before.contextId});if(usesLibrary())loadPage();message(success);return true;
  } catch (e) {
    if(preparingImport?.signal.aborted)return false;
    if(importing){ticket="";el("import-choices").hidden=true;}
    pending=false;renderList();message(e.message,true);await sync();return false;
  }
  finally {
    if (importing) {
      preparingImport = undefined;
      el("import-path").disabled = el("pick-source").disabled = el("import-choice").disabled = el("cancel-import").disabled = false;
    }
    pending=false;el("confirm-delete").disabled=false;el("submit-import").disabled=false;renderList();
  }
}
function assign(row, action) {
  const text = action === "remove" ? (row.linked ? "已移出工作区，原文件已保留。" : "已移出工作区，可在「已移出工作区」恢复。")
    : row.group === "parked" ? "已恢复到工作区。" : "已将「" + row.name + "」复制到 " + projectName() + "。";
  return mutate("set_project_skill", { ...selection(row), action }, text);
}
function manage(row, action) {
  return mutate("manage_personal_skill", { ...selection(row), action }, action === "restore" ? "已恢复到原来的个人技能目录。" : "已将「" + row.name + "」移入回收站。");
}
function documentMode() {
  el("source").hidden = !raw; el("reader").hidden = raw;
  el("source-toggle").textContent = raw ? "返回阅读视图" : "查看原文";
}
function translateReading(doc, units) {
  const spans = el("reading").querySelectorAll("[data-zh-unit]");
  const active = () => current === doc;
  function paint() {
    let left = 0;
    for (const span of spans) {
      const source = units[Number(span.dataset.zhUnit)];
      const zh = phrases.get(source.trim());
      if (zh === undefined) { left++; continue; }
      const display = source.replace(/\S[\s\S]*\S|\S/u, () => zh);
      if (span.textContent !== display) span.textContent = display;
    }
    el("reader-language").textContent = left ? "正在本机翻译，剩余 " + left + " 段…" : units.length ? "本机中文译文" : "";
  }
  paint();
  fillChinese(units, active, paint).catch(e => {
    if (active()) el("reader-language").textContent = "部分正文暂未翻译，可查看原文。" + e.message;
  });
}
function showLocations(rows, selected, trigger) {
  const panel=el("locations");panel.replaceChildren();
  if(!rows.length)return;
  if(rows.length===1){
    const details=node("details");
    details.append(node("summary","查看所在文件夹"),node("code",rows[0].file.replace(/[\\/]SKILL\.md$/,""),"path"));
    panel.append(details);return;
  }
  panel.append(node("h2","所在文件夹 · "+rows.length+" 处"));
  if(new Set(rows.map(r=>r.description?.trim()).filter(Boolean)).size>1)
    panel.append(node("p","各处的技能说明有差异，点击文件夹可查看对应的正文。","hint"));
  function locationButton(r){
    const button=node("button",undefined,"location");button.type="button";
    button.setAttribute("aria-pressed",String(r.file===selected.file));
    button.append(originBadge(r),node("code",r.file.replace(/[\\/]SKILL\.md$/,"")+(r.enabled===false?" · Codex 中已停用":"")));
    button.onclick=()=>{if(r.file!==selected.file)openSkill(r,trigger,rows);};
    return button;
  }
  panel.append(...rows.map(locationButton));
}
function updatePurpose(doc) {
  if(doc.purpose?.error){message("中文用途暂未生成，可先阅读下方的译文。");return;}
  if(!doc.purpose?.pending)return;
  message("正在本机整理中文用途，可以先阅读正文。");
  setTimeout(async()=>{
    if(current!==doc)return;
    try {
      const update=await call("read_project_skill",{...selection(doc),purposeOnly:true});
      if(current!==doc)return;
      Object.assign(doc,update);el("doc-title").textContent=titleOf(doc);el("doc-description").textContent=descriptionOf(doc);
      message("");updatePurpose(doc);
    }catch(e){if(current===doc)message(e.message,true);}
  },3500);
}
async function openSkill(row, trigger, existingLocations) {
  if (pending) return;
  closeConfirm(); const request = ++revision; message("正在读取 " + row.name + "…");
  try {
    const id=row.skillId || (row.manifestName || row.name).trim().normalize("NFC").toLowerCase();
    const [doc, positions]=await Promise.all([
      row.missing ? {...row,raw:"",body:""} : call("read_project_skill",selection(row)),
      existingLocations ? {locations:existingLocations} : call("list_machine_skills",{...location(),skillId:id,place:usesLibrary()?"main":"workspace",category:skillOrigin(row),candidates:choosing})
    ]);
    if (request !== revision) return;
    if(["project","parked"].includes(row.group) && !positions.locations.some(r=>r.file===row.file))
      positions.locations.unshift({...row,provider:row.group==="parked"?"本项目已移出":"当前文件夹"});
    current = doc; lastTrigger = trigger; if(!existingLocations)raw=false;
    rememberLabels(doc);
    for (const [s,zh] of doc.translations || []) phrases.set(s,zh);
    el("doc-title").textContent = titleOf(doc); el("doc-path").textContent = positions.locations.length?"":doc.file;
    el("doc-id").textContent = doc.name;
    const selected=positions.locations.find(r=>r.file===row.file) || row;
    showLocations(positions.locations,selected,trigger);
    el("doc-source").replaceChildren(originBadge(selected));
    if(selected.enabled===false)el("doc-source").append(node("span","Codex 中已停用"));
    if(selected.group==="plugin" && selected.pluginId)el("doc-source").append(node("code",selected.pluginId));
    if(selected.author)el("doc-source").append(node("span","作者 "+selected.author));
    el("doc-origin").textContent = [originHint(selected),doc.linked && doc.source ? "链接指向 "+doc.source : ""].filter(Boolean).join("\n");
    el("doc-actions").replaceChildren(...actionsFor({...selected,skillId:undefined}).children);
    const del=el("doc-actions").querySelector(".danger");if(del){del.textContent="删除此处的技能";del.setAttribute("aria-label","删除此处的技能 "+selected.name);}
    el("doc-description").textContent = doc.missing?"此处的链接已失效，找不到技能原文件。":descriptionOf(doc); el("source").textContent = doc.raw;
    el("source-toggle").disabled=!!doc.missing;
    const units = [];
    el("reading").innerHTML = markdown.render(doc.body, { units });
    translateReading(doc, units);
    for (const link of el("reading").querySelectorAll("a")) {
      if (!/^https?:\/\//i.test(link.getAttribute("href") || "")) link.replaceWith(...link.childNodes);
      else link.onclick = event => { event.preventDefault(); app.openLink({ url: link.href }).catch(e => message(e.message, true)); };
    }
    documentMode(); el("overview").hidden = true; el("groups").hidden = true; el("detail").hidden = false; el("warnings").hidden = true;
    message("");updatePurpose(doc);
    if(existingLocations)el("locations").querySelector('[aria-pressed="true"]')?.focus();
    else {el("back").focus();window.scrollTo(0, 0);}
  } catch (e) { if (request === revision) { message(e.message, true); await sync(); } }
}
function back() {
  ++revision; closeConfirm(); current = null; el("overview").hidden = false; el("groups").hidden = false; el("detail").hidden = true; el("warnings").hidden = false;
  message(""); lastTrigger?.focus();
}
el("back").onclick = back; el("source-toggle").onclick = () => { raw = !raw; documentMode(); };
document.addEventListener("keydown", e => { if (e.key === "Escape") { if (deleting) closeConfirm(); else if (current) back(); } });
el("category").onchange=()=>{closeConfirm();libraryPage=undefined;renderList();loadPage();};
el("query").oninput=()=>{
  renderList();if(usesLibrary()){++pageRequest;clearTimeout(pageTimer);pageTimer=setTimeout(()=>loadPage(),160);}
};
el("refresh").onclick=async()=>{await sync(false);if(usesLibrary())loadPage(0,true);if(choosing)loadRecommendations(true);};
function refreshVisible(){if(!document.hidden){sync();if(catalog && usesLibrary() && !current && !deleting && !pending)loadPage(libraryPage?.offset||0);}}
window.addEventListener("focus",refreshVisible);
document.addEventListener("visibilitychange",refreshVisible);
setInterval(()=>{if(!document.hidden && Date.now()-lastScan>16000)refreshVisible();},20000);
function theme(ctx){if(ctx?.theme)document.documentElement.style.colorScheme=ctx.theme;}
function hostRefresh(){clearTimeout(hostTimer);hostTimer=setTimeout(refreshVisible,100);}
app.onhostcontextchanged=ctx=>{theme(ctx);if(connected)hostRefresh();};
app.ontoolresult=result=>{
  try{const data=unpack(result);if(!Array.isArray(data.skills))return;if(!catalog){++contextRequest;applyCatalog(data);message("");}if(connected)hostRefresh();}
  catch(e){message(e.message,true);}
};
app.connect().then(async()=>{
  connected=true;theme(app.getHostContext());
  const previousPageRequest=pageRequest;
  await sync();
  if(usesLibrary() && previousPageRequest===pageRequest)loadPage();
}).catch(e=>message("连接本地技能服务失败："+e.message,true));
