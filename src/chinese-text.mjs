import MarkdownIt from "markdown-it";

const names = {
  "aigc-reduce": "论文表达润色", "batch-development": "分批开发", "bb-browser-sites": "站点内容读取",
  "choreograph": "动效编排", "codegraph": "代码结构分析", "codex-cmd": "设置 Codex 任务规则", "computer-history": "电脑活动记录",
  "context-continuity": "跨会话接续", "context-shears": "上下文精简", "create-statusline": "创建状态栏",
  "cy-claw-proxy-recovery": "服务器代理恢复", "documents": "文档编辑", "docx": "Word 文档处理",
  "ego-browser": "Ego 浏览器操作", "emil-design-eng": "界面细节与交互设计", "find-skills": "查找和安装技能",
  "frontend-design": "前端界面设计", "frontend-slides": "网页演示文稿", "gestures": "手势交互",
  "hatch-pet": "创建动画宠物", "hindsight-coding-agent": "编程助手记忆", "html-ppt": "网页幻灯片",
  "imagegen": "图片生成与编辑", "impeccable": "界面设计与改进", "improve-animations": "动效评估与优化",
  "openai-docs": "OpenAI 开发文档", "pdf": "PDF 文档处理", "personal-backend-growth-operator": "后端开发学习",
  "playwright": "浏览器自动化测试", "presentations": "演示文稿制作", "project-handoff": "项目交接",
  "remotion-best-practices": "Remotion 视频制作", "reverse-engineer-anything": "软件逆向分析",
  "review-agent": "代码审查", "skill-creator": "创建技能", "skill-installer": "安装技能",
  "excel-live-control": "Excel 实时操作", "spreadsheets": "电子表格处理", "tabbit": "Tabbit 浏览器操作",
  "template-creator": "创建可复用模板", "visualize": "交互式可视化", "xlsx": "Excel 表格处理"
};
// Installation scope is evidence of origin, not of who wrote the skill.
export function skillOrigin(row) {
  if (row.group === "plugin") {
    return /^[^@]+@openai-(bundled|primary-runtime)$/.test(row.pluginId) ? "官方插件" : "插件";
  }
  if (row.group === "system") return row.scope === "admin" ? "管理员配置" : row.scope === "system" ? "官方内置" : "系统技能";
  if (row.group === "personal") return row.linked ? "个人引用" : "个人安装";
  if (row.group === "project") return row.linked ? "项目引用" : "项目本地";
  return {inherited:"上级目录", parked:"已移出", trash:"回收站"}[row.group] || row.provider || "";
}
export function titleSource(name) {
  return name.split(":").at(-1).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim();
}
export function knownTitle(name) {
  const key = name.split(":").at(-1).toLowerCase();
  return Object.hasOwn(names, key) ? names[key] : "";
}
const han = /\p{Script=Han}/u;
const acronym = /^(?:API|CLI|CPU|CSS|DOM|GPU|HTML|HTTP|HTTPS|IDE|JSON|LLM|MCP|PDF|SDK|SQL|SSH|SVG|TTS|UI|URL|URLs|UX|XML|YAML)$/;
const product = /^(?:CodeGraph|Codex|ChatGPT|OpenAI|Claude|Cursor|Gemini|GitHub|GitLab|Figma|Sentry|Playwright|Remotion|PowerPoint|Excel|Hindsight|Tabbit|Ollama)$/i;
export const containsProduct = /\b(?:CodeGraph|Tabbit|Sentry|Claude|Cursor|OpenYida)\b/i;
export function needsChinese(text) {
  const s = text.trim();
  if (!/[a-z]{2}/i.test(s) || acronym.test(s) || product.test(s) || /^[A-Z][A-Z\d]*[_./:-][A-Z\d_.:/-]*$/.test(s)) return false;
  if (han.test(s)) return /\b[A-Za-z]{2,}(?:[ ,]+[A-Za-z]{2,}){2,}\b/.test(s);
  if (/^[a-z][a-z0-9-]*(?:,\s*[a-z][a-z0-9-]*){2,}$/.test(s)) return false;
  return !/^(?:https?:\/\/\S+|\S+@\S+\.\S+|[\w@.~-]*\/[^\s]*|\$?\w+\.(?:md|html?|tsx?|jsx?|py|json|ya?ml|sh|toml|css)|--[\w-]+|`[\s\S]*`)$/.test(s);
}
export const markdown = new MarkdownIt({ html: false });
function renderText(tokens,i,options,env) {
  const value = tokens[i].content;
  const safe = markdown.utils.escapeHtml(value);
  if (!env.units || !needsChinese(value)) return safe;
  const index = env.units.push(value) - 1;
  return '<span data-zh-unit="' + index + '">' + safe + '</span>';
}
markdown.renderer.rules.image = renderText;
markdown.renderer.rules.text = renderText;
export function bodyTexts(body) {
  const texts = new Set();
  for (const block of markdown.parse(body, {})) {
    for (const token of block.children || []) {
      if ((token.type === "text" || token.type === "image") && needsChinese(token.content)) texts.add(token.content.trim());
    }
  }
  return [...texts];
}
export function stringsFor(row) {
  return [knownTitle(row.name) ? "" : titleSource(row.name), row.description || ""].map(s=>s.trim()).filter(needsChinese);
}
