import {createHash} from "node:crypto";
import reviewed from "./reviewed-uses.json" with {type:"json"};
import {needsChinese} from "./chinese-text.mjs";
import {skillId} from "./library-view.mjs";

const digest = text=>createHash("sha256").update(text).digest("hex");
export function createPurposes(db, worker) {
  db.exec("CREATE TABLE IF NOT EXISTS purpose (id TEXT PRIMARY KEY, title TEXT NOT NULL, purpose TEXT NOT NULL)");
  const read=db.prepare("SELECT title,purpose FROM purpose WHERE id=?");
  const write=db.prepare("INSERT OR REPLACE INTO purpose VALUES(?,?,?)");
  const entries=new Map(), queue=new Map();
  let active=false, closed=false, error="", retryAfter=0;
  function entry(row) {
    const name=skillId(row.manifestName || row.name), description=(row.description || "").trim();
    const context=row.purposeContext || "";
    const key=[name,description,context].join("\0");
    if (!entries.has(key)) {
      const id=digest("plain-zh/qwen2.5-3b/v1\0"+key);
      const checked=Object.hasOwn(reviewed,name) && reviewed[name];
      const value=checked && checked.sources.includes(digest(description).slice(0,24)) ? checked : read.get(id);
      entries.set(key,{id,name,description,context,value,needed:!!description && needsChinese(description)});
    }
    return entries.get(key);
  }
  async function pump() {
    if (active || closed) return;
    active=true;
    try {
      while (!closed && queue.size) {
        const job=queue.values().next().value;queue.delete(job);
        job.value=read.get(job.id);
        if (!job.value) {
          const [result]=await worker.run([{name:job.name,description:job.description,context:job.context}]);
          if(closed)return;
          write.run(job.id,result.title,result.purpose);job.value=result;
        }
        job.wait.resolve(job.value);job.wait=null;
      }
    } catch(e) {
      error=e.message;retryAfter=Date.now()+60000;queue.clear();
      for(const item of entries.values())if(item.wait){item.wait.reject(e);item.wait=null;}
    } finally {active=false;}
  }
  function request(row, priority=false) {
    const job=entry(row);
    if(job.value || !job.needed || row.missing)return Promise.resolve(job.value);
    if(closed || Date.now()<retryAfter)return Promise.reject(Error(error || "中文用途服务已关闭"));
    if(!job.wait){job.wait=Promise.withResolvers();queue.set(job,job);}
    if(priority && queue.delete(job)){
      const rest=[...queue.values()];queue.clear();queue.set(job,job);for(const item of rest)queue.set(item,item);
    }
    queueMicrotask(pump);return job.wait.promise;
  }
  return {
    lookup(row){return entry(row).value;},
    warm(rows,priority=false){let pending=false;for(const row of priority?[...rows].reverse():rows){const job=entry(row);
      if(job.needed && !job.value && !row.missing && Date.now()>=retryAfter){pending=true;request(row,priority).catch(()=>{});}
    }return {pending,error:Date.now()<retryAfter?error:""};},
    request,
    close(){closed=true;worker.close();queue.clear();for(const item of entries.values())item.wait?.reject(Error("已关闭中文用途服务"));}
  };
}
