import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { bodyTexts, containsProduct, knownTitle, needsChinese, stringsFor, titleSource } from "./chinese-text.mjs";
import { splitDocument } from "./skills.mjs";
import { createPurposes } from "./purposes.mjs";

export const modelDir = path.join(os.homedir(), ".local", "share", "codex-skills-panel", "translation");
const version = "zh-Hans/argos-en-zh-1.9/technical-3";
const hash = s => createHash("sha256").update(s).digest("hex");

function localWorker(dataDir, script, valid = v => typeof v === "string" && v.trim()) {
  let process, active, idleTimer, reason = "";
  function stop() { clearTimeout(idleTimer); if (process) process.kill(); process = null; }
  function start() {
    const python = os.platform() === "win32" ? "venv/Scripts/python.exe" : "venv/bin/python";
    const child = spawn(path.join(dataDir, python), ["-B", "-u", script, dataDir],
      { stdio: ["pipe", "pipe", "pipe"], env: { ...globalThis.process.env, PYTHONUTF8: "1" }, windowsHide: true });
    process = child; reason = "";
    const lines = createInterface({ input: child.stdout });
    function failed(error) {
      if (process !== child) return;
      process = null; active?.reject(error); active = null;
    }
    child.on("error", e => failed(new Error("本机翻译组件未就绪：" + e.message)));
    child.stdin.on("error", failed);
    child.stderr.on("data", b => { reason = (reason + b.toString()).slice(-450); });
    child.on("close", () => failed(new Error("本机翻译进程已结束。" + reason.trim())));
    lines.on("line", line => {
      if (process !== child || !active) return;
      const job = active; active = null;
      try {
        const answer = JSON.parse(line);
        if (answer.error) throw new Error(answer.error);
        if (!Array.isArray(answer.values) || answer.values.length !== job.size || !answer.values.every(valid)) throw new Error("本机翻译结果不完整。");
        job.resolve(answer.values);
      } catch (e) { job.reject(e); }
    });
  }
  return {
    async run(texts) {
      clearTimeout(idleTimer); if (!process) start();
      const child = process;
      const timeout = setTimeout(() => { if (process === child) child.kill(); }, 90000);
      try {
        return await new Promise((resolve,reject) => {
          active = {resolve,reject,size:texts.length};
          child.stdin.write(JSON.stringify(texts) + "\n");
        });
      } finally {
        clearTimeout(timeout); idleTimer = setTimeout(stop, 30000); idleTimer.unref();
      }
    },
    close() { if (active) { active.reject(new Error("已关闭翻译服务。")); active = null; } stop(); }
  };
}

export function createTranslations({ dataDir = modelDir, script, runBatch, purposeWorker } = {}) {
  mkdirSync(dataDir, {recursive:true, mode:0o700});
  const file = path.join(dataDir, "chinese-cache.sqlite");
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS translation (id TEXT PRIMARY KEY, zh TEXT NOT NULL)");
  const read = db.prepare("SELECT zh FROM translation WHERE id = ?");
  const write = db.prepare("INSERT OR REPLACE INTO translation(id,zh) VALUES(?,?)");
  const memory = new Map(), pending = new Map(), seen = new Map();
  const visible = new Set(), background = new Set();
  const worker = localWorker(dataDir, script);
  const purposes = createPurposes(db,purposeWorker || localWorker(dataDir,path.join(path.dirname(script || "."),"explain.py"),
    v=>typeof v?.title==="string" && typeof v.purpose==="string" && /\p{Script=Han}/u.test(v.purpose)));
  let busy = false, closed = false, retryAfter = 0, lastError;
  const id = s => hash(version + (containsProduct.test(s) || /\b(decks?|slides?|visual fidelity|fix plan)\b/i.test(s) ? "/product-terms-v2" : "") + "\0" + s);
  function lookup(text) {
    const s = text.trim();
    if (!needsChinese(s)) return s;
    if (!memory.has(s)) {
      const row = read.get(id(s));
      if (row) memory.set(s, row.zh);
    }
    return memory.get(s);
  }
  function rejectAll(error) {
    for (const item of pending.values()) item.reject(error);
    pending.clear(); visible.clear(); background.clear();
  }
  async function pump() {
    if (busy || closed) return;
    busy = true;
    try {
      while (visible.size || background.size) {
        const batch = []; let chars = 0;
        while ((visible.size || background.size) && batch.length < 48 && chars < 4200) {
          const queue = visible.size ? visible : background;
          const source = queue.values().next().value;
          queue.delete(source);
          const cached = lookup(source);
          if (cached !== undefined) { pending.get(source).resolve(cached); pending.delete(source); }
          else { batch.push(source); chars += source.length; }
        }
        if (!batch.length) continue;
        const translated = await (runBatch || worker.run)(batch);
        if (closed) break;
        db.exec("BEGIN");
        try { batch.forEach((s,i) => write.run(id(s),translated[i])); db.exec("COMMIT"); }
        catch (e) { db.exec("ROLLBACK"); throw e; }
        batch.forEach((s,i) => { memory.set(s,translated[i]); pending.get(s).resolve(translated[i]); pending.delete(s); });
      }
    } catch (e) { lastError = e; retryAfter = Date.now() + 15000; rejectAll(e); }
    finally { busy = false; }
  }
  function request(texts, priority = true) {
    const jobs = texts.map(text => {
      const s = text.trim(), cached = lookup(s);
      if (cached !== undefined) return cached;
      if (closed || Date.now() < retryAfter) return Promise.reject(lastError || new Error("翻译服务已关闭。"));
      if (!pending.has(s)) {
        pending.set(s, Promise.withResolvers());
        (priority ? visible : background).add(s);
      } else if (priority && background.delete(s)) visible.add(s);
      return pending.get(s).promise;
    });
    if (!busy && (visible.size || background.size)) queueMicrotask(pump);
    return Promise.all(jobs);
  }
  function labels(row) {
    const use=purposes.lookup(row);
    if(use)return {...row, zhName:use.title,zhDescription:use.purpose,hasPurpose:true};
    return { ...row, zhName: knownTitle(row.name) || lookup(titleSource(row.name)) || "",
      zhDescription: lookup(row.description || "") || "" };
  }
  async function warmBody(row) {
    const file = row.realFile || row.file;
    if (closed || row.missing || row.group === "trash") return;
    const raw = await fs.readFile(file,"utf8");
    const digest = hash(raw);
    if (closed || seen.get(file) === digest) return;
    seen.set(file,digest);
    let body;
    try { body = splitDocument(raw).body; }
    catch { body = raw.replace(/^---[^\S\n]*\n[\s\S]*?\n---[^\S\n]*(?:\n|$)/,""); }
    try { await request(bodyTexts(body), false); }
    catch (e) { if (seen.get(file) === digest) seen.delete(file); throw e; }
  }
  function catalog(data) {
    const rows = data.skills;
    purposes.warm(rows.filter(row=>row.group!=="trash"));
    request(rows.flatMap(stringsFor), false).catch(() => {});
    for (const row of rows) warmBody(row).catch(() => {}); // Foreground requests report errors directly in the panel.
    return { ...data, skills: rows.map(labels) };
  }
  function document(doc) {
    const translations = [];
    for (const s of bodyTexts(doc.body)) {
      const zh = lookup(s);
      if (zh !== undefined) translations.push([s,zh]);
    }
    return { ...labels(doc), translations };
  }
  return { request, lookup, labels, catalog, document, warmBody, purposes,
    close() { closed = true; rejectAll(new Error("已关闭翻译服务。")); purposes.close(); worker.close(); db.close(); } };
}
