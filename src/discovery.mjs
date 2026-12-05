import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { splitDocument, purposeContext } from "./skills.mjs";
import { libraryPage } from "./library-view.mjs";

const home = os.homedir();
const store = path.join(home, ".local/share/codex-skills-panel/machine-index.json");
const ignored = [".skills-panel-trash", ".Trash", ".Trashes", ".git", ".Spotlight-V100", ".fseventsd", ".DocumentRevisions-V100"];
const isGone = e => ["ENOENT","ENOTDIR","ELOOP"].includes(e.code);
const isDenied = e => ["EPERM","EACCES"].includes(e.code);
const own = process.getuid?.();
function protectedSource(file) {
  return /^\/(?:System|Library|Applications|usr|bin|sbin)\//.test(file) ||
    /\/(?:[^/]+\.app|\.system|node_modules|site-packages|\.npm|\.pnpm-store|Cellar)\//.test(file) ||
    /\/(?:plugins\/(?:cache|marketplaces)|\.(?:cursor|vscode(?:-insiders)?)\/extensions)\//.test(file);
}
function rank(file) {
  if (file.startsWith(home+"/") && /^\.(?:claude|agents|cursor|gemini|codex|openclaw)\/skills\//.test(file.slice(home.length+1))) return 0;
  if (file.startsWith(home + "/") && !file.slice(home.length+1).startsWith(".") && !file.startsWith(home+"/Library/")) return 1;
  return file.startsWith("/Volumes/") ? 2 : 3;
}
async function macRoots() {
  const roots = ["/"];
  if (process.platform !== "darwin") return roots;
  const data = "/System/Volumes/Data";
  for (const entry of await fs.readdir(data,{withFileTypes:true})) {
    if (!entry.isDirectory() || ignored.includes(entry.name)) continue;
    const inside=path.join(data,entry.name), outside=path.join("/",entry.name);
    const a=await fs.stat(inside).catch(()=>null), b=await fs.stat(outside).catch(()=>null);
    if (a && (!b || a.dev!==b.dev || a.ino!==b.ino)) roots.push(inside);
  }
  return roots;
}
async function* pathsFrom(child) {
  let tail = Buffer.alloc(0);
  for await (const chunk of child.stdout) {
    const data=tail.length ? Buffer.concat([tail,chunk]) : chunk;
    let start=0, end;
    while ((end=data.indexOf(0,start))!==-1) { yield data.toString("utf8",start,end); start=end+1; }
    tail=data.subarray(start);
  }
}

export function createMachineIndex({ roots, cache = store, onChanged = ()=>{} } = {}) {
  let rows=[], byFile=new Map(), task, loaded, lastScan=0, skipped=0, failure="", child, closed=false;
  let writing=Promise.resolve(), diskTime=0;
  const changes=new Map();
  function persist(){
    const json=JSON.stringify({version:2,at:lastScan,skipped,rows});
    const write=async()=>{
      await fs.mkdir(path.dirname(cache),{recursive:true,mode:0o700});
      const tmp=cache+"."+process.pid+".tmp";
      await fs.writeFile(tmp,json,{mode:0o600});await fs.rename(tmp,cache);
      diskTime=(await fs.stat(cache)).mtimeMs;
    };
    writing=writing.then(write,write);return writing;
  }
  const remember = list => {
    rows=list;
    byFile=new Map();
    for (const r of rows) for (const file of [r.file,r.realFile,...(r.aliases || [])]) byFile.set(file,r);
  };
  async function load() {
    if(loaded && !task){
      const stat=await fs.stat(cache).catch(()=>null);
      if(stat && stat.mtimeMs>diskTime)loaded=null;
    }
    return loaded ??= (async()=>{
      try {const saved=JSON.parse(await fs.readFile(cache,"utf8")); if(saved.version===2) {diskTime=(await fs.stat(cache)).mtimeMs;lastScan=saved.at; skipped=saved.skipped; remember(saved.rows);} }
      catch(e){if(e.code!=="ENOENT") failure="上次索引无法读取，正在重建。";}
    })();
  }
  async function scanDisk() {
    changes.clear();
    const found=new Map(), processed=new Set();
    let denied=0, lastError="", nextPreview=160;
    async function enter(file) {
      if (processed.has(file) || closed) return; processed.add(file);
      if (file.split("/").some(p=>ignored.includes(p)||p.startsWith(".skills-panel-import-")||p.startsWith("skills-panel-download-"))) return;
      try {
        const stat=await fs.stat(file,{bigint:true}); if(!stat.isFile())return;
        const key=stat.dev+":"+stat.ino;
        const existing=found.get(key);
        if(existing && existing.file===existing.realFile) {
          if(existing.file!==file && !existing.aliases.includes(file)) existing.aliases.push(file);
          return;
        }
        // Read the manifest only. Companion scripts never run during discovery.
        const raw=await fs.readFile(file,"utf8");let meta,body;
        try{({meta,body}=splitDocument(raw));}catch{return;}
        if(typeof meta.name!=="string"||!meta.name.trim()||typeof meta.description!=="string"||!meta.description.trim())return;
        const realFile=await fs.realpath(file), dir=path.dirname(file);
        const removable=file===realFile && Number(stat.uid)===own && !protectedSource(file) && !protectedSource(realFile);
        const row={file,realFile,identity:key,realDir:path.dirname(realFile),name:meta.name,description:meta.description,purposeContext:purposeContext(meta.description,body),group:"machine",source:dir,removable,aliases:[]};
        const other=found.get(key);
        if(!other)found.set(key,row);
        else if(other.file!==file){
          if(file===realFile && other.file!==other.realFile){
            row.aliases=[other.file,...other.aliases.filter(f=>f!==file)];found.set(key,row);
          }else if(!other.aliases.includes(file))other.aliases.push(file);
        }
      } catch(e) { if(isDenied(e)) denied++; else if(!isGone(e)) lastError=e.message; }
    }
    async function run(command,args,spotlight=false) {
      child=spawn(command,args,{stdio:["ignore","pipe","pipe"]});
      const proc=child;
      const finished=new Promise((resolve,reject)=>{proc.once("error",reject);proc.once("close",code=>resolve(code));});
      finished.catch(()=>{});
      const errors=createInterface({input:proc.stderr});
      errors.on("line",line=>{if(/permission denied|operation not permitted/i.test(line))denied++;else if(!/no such file|not a directory/i.test(line))lastError=line;});
      let batch=[];
      const flush=async()=>{await Promise.all(batch.map(enter));batch=[];if(!lastScan && found.size>=nextPreview){remember([...found.values()]);nextPreview=found.size+400;}};
      try {
        for await(const name of pathsFrom(proc)) {
          if(closed)break;
          const file=path.basename(name)==="SKILL.md"?name:path.basename(path.dirname(name))==="skills"?path.join(name,"SKILL.md"):"";
          if(file)batch.push(file);
          if(batch.length===24)await flush();
        }
        await flush();const code=await finished;
        if(!spotlight && code!==0 && !denied && !lastError && !closed)lastError="扫描进程中断（"+code+"）";
      }finally{errors.close();}
    }
    if(!roots && process.platform==="darwin") await run("/usr/bin/mdfind",["-0","kMDItemFSName == 'SKILL.md'"],true);
    if(closed)return;
    const top=roots || await macRoots();
    const prune=[...ignored.map(name=>["-name",name]),["-name",".skills-panel-import-*"],["-name","skills-panel-download-*"],...["/dev","/proc","/sys","/System/Volumes/Data"].map(p=>["-path",p])].flatMap((pair,i)=>i?["-o",...pair]:pair);
    await run("/usr/bin/find",[...top,"(",...prune,")","-prune","-o","(","-name","SKILL.md","-o","(","-type","l","-path","*/skills/*",")",")","-print0"]);
    if(closed)return;
    const fresh=[...found.values()].filter(r=>!changes.has(r.file));
    fresh.push(...[...changes.values()].filter(Boolean)); changes.clear();
    const next=fresh.sort((a,b)=>rank(a.file)-rank(b.file)||a.name.localeCompare(b.name)||a.file.localeCompare(b.file));
    if(lastScan)onChanged(next.filter(r=>{
      const previous=byFile.get(r.file);
      return !previous || previous.description!==r.description || previous.name!==r.name ||
        previous.purposeContext!==undefined && previous.purposeContext!==r.purposeContext;
    }));
    remember(next);skipped=denied;failure=lastError;lastScan=Date.now();
    await persist();
  }
  async function start(force=false) {
    await load();
    if(!task && !closed && (force||Date.now()-lastScan>10*60*1000)) {
      failure="";
      task=scanDisk().catch(e=>{failure=e.message;}).finally(()=>{task=null;});
    }
  }
  function page(options,labels,catalog=[]) {
    return {...libraryPage(rows,catalog,options,labels),running:!!task,skipped,lastScan,error:failure};
  }
  async function forget(file){
    const row=byFile.get(file);if(!row)return;
    if(file!==row.file){
      const next={...row,aliases:row.aliases.filter(p=>p!==file)};
      if(task)changes.set(row.file,next);
      remember(rows.map(r=>r===row?next:r));await persist();return;
    }
    const other=rows.filter(r=>r!==row);
    if(task)changes.set(file,null);
    for(const alias of row.aliases){
      const realFile=await fs.realpath(alias).catch(()=>null);if(!realFile)continue;
      const remaining=[];
      for(const otherFile of row.aliases)if(otherFile!==alias && await fs.stat(otherFile).catch(()=>null))remaining.push(otherFile);
      const info=await fs.stat(alias);
      const next={...row,file:alias,realFile,realDir:path.dirname(realFile),source:path.dirname(alias),
        removable:info.uid===own && alias===realFile && !protectedSource(realFile),aliases:remaining};
      other.push(next);if(task)changes.set(alias,next);break;
    }
    remember(other);await persist();
  }
  async function restore(file){
    const raw=await fs.readFile(file,"utf8"), {meta,body}=splitDocument(raw), realFile=await fs.realpath(file);
    const info=await fs.stat(file,{bigint:true}),identity=info.dev+":"+info.ino;
    const existing=rows.find(r=>r.identity===identity);
    if(existing){if(existing.file!==file&&!existing.aliases.includes(file))existing.aliases.push(file);remember(rows);}
    else{
      const restored={file,realFile,identity,realDir:path.dirname(realFile),source:path.dirname(file),name:meta.name,description:meta.description,
        purposeContext:purposeContext(meta.description,body),group:"machine",removable:Number(info.uid)===own && file===realFile && !protectedSource(realFile),aliases:[]};
      if(task)changes.set(file,restored);remember([...rows,restored]);
    }
    await persist();
  }
  return {start,page,get:file=>byFile.get(file),forget,restore,async ready(){await task;},close(){closed=true;child?.kill();}};
}
