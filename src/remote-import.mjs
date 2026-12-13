import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run=promisify(execFile);
const python=process.platform==="win32"?"python":"python3";
const shorthand=/^[\w.-]+\/[\w.-]+$/;
export function isRemoteSource(input){return /^https?:\/\//i.test(input)||shorthand.test(input);}
export function remoteLocation(source) {
  const url=new URL(shorthand.test(source)?"https://github.com/"+source:source);
  if(url.protocol!=="https:"||url.username||url.password)throw Error("请输入 HTTPS 技能链接。");
  const parts=url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const [owner,name,kind,...tail]=parts;
  const raw=url.hostname==="raw.githubusercontent.com", github=url.hostname==="github.com"||raw, directory=url.hostname==="skills.sh";
  if(!github&&!directory || github && !raw && ["archive","releases"].includes(kind))return {url:url.href};
  if(!/^[\w.-]+$/.test(owner||"")||!/^[\w.-]+$/.test(name||""))throw Error("GitHub 链接需要所有者和仓库名。");
  if(directory && (!kind || tail.length))throw Error("请粘贴 skills.sh 上具体技能的链接。");
  if(github&&!raw&&kind&&!["tree","blob","raw"].includes(kind))throw Error("请粘贴 GitHub 仓库、技能目录或 SKILL.md 的链接。");
  const repo=owner+"/"+name.replace(/\.git$/,"");
  return {repo,slug:directory?kind:"",refPath:(raw?parts.slice(2):tail).join("/").replace(/^refs\/(?:heads|tags)\//,"")};
}
async function githubArchive(loc,signal) {
  let ref="HEAD", scope="";
  if(loc.refPath){
    const {stdout}=await run("git",["-c","credential.helper=","ls-remote","--heads","--tags","https://github.com/"+loc.repo+".git"],{env:{...process.env,GIT_TERMINAL_PROMPT:"0"},signal,timeout:20000,maxBuffer:12*1024*1024});
    const refs=stdout.trim().split("\n").map(line=>{const [sha,r]=line.split(/\s+/);return {sha,name:r?.replace(/^refs\/(?:tags|heads)\//,"")};})
      .filter(r=>r.name&&(loc.refPath===r.name||loc.refPath.startsWith(r.name+"/"))).sort((a,b)=>b.name.length-a.name.length);
    const chosen=refs[0] || (/^[a-f0-9]{7,40}(?:\/|$)/i.test(loc.refPath)?{name:loc.refPath.split("/")[0],sha:loc.refPath.split("/")[0]}:null);
    if(!chosen)throw Error("找不到链接中的 GitHub 分支或版本。");
    ref=chosen.sha;scope=loc.refPath.slice(chosen.name.length).replace(/^\//,"").replace(/(?:^|\/)SKILL\.md$/,"");
  }
  return {url:"https://codeload.github.com/"+loc.repo+"/zip/"+encodeURIComponent(ref),scope};
}
async function download(url,dest,signal) {
  const timeout=AbortSignal.timeout(90000);
  const response=await fetch(url,{signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(!response.ok)throw Error("下载失败（HTTP "+response.status+"），请核对公开链接。");
  if(new URL(response.url).protocol!=="https:")throw Error("下载需要 HTTPS 链接。");
  const out=await fs.open(dest,"wx",0o600);let size=0;
  try{for await(const bytes of response.body){size+=bytes.length;if(size>128*1024*1024)throw Error("下载文件超过 128 MB。");await out.writeFile(bytes);}}
  finally{await out.close();}
}
export function createRemoteImporter(archiveScript) {
  const prepared=new Map();
  async function dispose(session){clearTimeout(session.timer);prepared.delete(session.id);await fs.rm(session.tmp,{recursive:true,force:true});}
  async function begin(source,signal,id=randomUUID()) {
    const loc=remoteLocation(source), origin=loc.repo?await githubArchive(loc,signal):loc;
    const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"skills-panel-download-"));
    try{
      const file=path.join(tmp,"source");await download(origin.url,file,signal);
      const fd=await fs.open(file);const head=Buffer.alloc(4);try{await fd.read(head,0,4,0);}finally{await fd.close();}
      const zip=head[0]===80&&head[1]===75;
      const format=loc.repo?"github":"zip";
      let choices;
      if(zip){
        const {stdout}=await run(python,[archiveScript,"list",file,format],{signal,maxBuffer:8*1024*1024,env:{...process.env,PYTHONUTF8:"1"}});
        choices=JSON.parse(stdout);
        if(origin.scope)choices=choices.includes(origin.scope)?[origin.scope]:choices.filter(p=>p.startsWith(origin.scope+"/"));
        if(loc.slug)choices=choices.filter(p=>path.posix.basename(p)===loc.slug);
      } else {
        if(loc.repo)throw Error("GitHub 返回的内容不是技能压缩包。");
        const manifest=path.join(tmp,"skill");await fs.mkdir(manifest);await fs.rename(file,path.join(manifest,"SKILL.md"));choices=["."];
      }
      signal?.throwIfAborted();
      if(!choices.length)throw Error("这个链接中没有找到 SKILL.md。");
      const s={id,tmp,file,zip,format,choices,source};
      s.timer=setTimeout(()=>dispose(s).catch(()=>{}),15*60*1000);s.timer.unref();prepared.set(s.id,s);return s;
    }catch(e){await fs.rm(tmp,{recursive:true,force:true});throw e;}
  }
  async function use({source,ticket,choice,prepare},install,signal) {
    const s=ticket?prepared.get(ticket):await begin(source,signal,prepare);
    if(!s||s.source!==source)throw Error("链接选择已过期，请重新读取链接。");
    if(prepare || (!choice && s.choices.length>1))return {ticket:s.id,choices:s.choices};
    const picked=choice||s.choices[0];
    if(!s.choices.includes(picked))throw Error("请选择列表中的技能。");
    prepared.delete(s.id);clearTimeout(s.timer);
    try {
      const folder=path.join(s.tmp,"skill");
      if(s.zip){await fs.mkdir(folder);await run(python,[archiveScript,"extract",s.file,s.format,picked,folder],{signal,maxBuffer:1024*1024,env:{...process.env,PYTHONUTF8:"1"}});}
      signal?.throwIfAborted();
      return await install(folder);
    }finally{await dispose(s);}
  }
  async function discard(ticket) {
    const session=prepared.get(ticket);
    if(session)await dispose(session);
  }
  return {use,discard,async close(){await Promise.all([...prepared.values()].map(dispose));}};
}
