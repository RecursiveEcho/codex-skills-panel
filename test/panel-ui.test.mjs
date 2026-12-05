import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

class Element {
  constructor() {
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.classList = { toggle() {} };
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.isConnected = true;
    this.text = "";
  }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(""); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.text = ""; this.children = children; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  get childElementCount() { return this.children.length; }
  focus() {}
  scrollIntoView() {}
}

test("the panel hides stale counts during a config error and recovers automatically", async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const handlers = {};
  const document = {
    hidden: false,
    documentElement: { style: {} },
    getElementById: element,
    createElement: () => new Element(),
    addEventListener: (name, handler) => { handlers[name] = handler; }
  };
  const project = "/fixture/project";
  const skills = [{ name: "示例技能", description: "读取示例", group: "project", file: project + "/.agents/skills/example/SKILL.md", registered: true }];
  const healthy = { project, skills, warnings: [], canAssign: true, contextId: "fixture" };
  const failed = { ...healthy, skills: [], canAssign: false, loadError: "Codex 配置读取失败" };
  const host = {
    catalog: failed,
    async connect() {},
    getHostContext() { return {}; },
    async callServerTool({ name }) {
      if (name === "skills_context") return { structuredContent: this.catalog };
      if (name === "list_machine_skills") {
        if (this.catalog.loadError) return { isError: true, content: [{ type: "text", text: this.catalog.loadError }] };
        return { structuredContent: { skills: [], total: 1, matched: 1, offset: 0 } };
      }
      if (name === "set_project_skill" || name === "read_project_skill") {
        return { isError: true, content: [{ type: "text", text: this.catalog.loadError }] };
      }
      throw new Error("Unexpected tool " + name);
    }
  };
  const bundle = await build({
    entryPoints: ["src/panel.mjs"], bundle: true, platform: "browser", format: "iife", write: false,
    plugins: [{ name: "fixture-app", setup(builder) {
      builder.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({ path: "fixture", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export class App { constructor() { return globalThis.testHost; } }", loader: "js" }));
    } }]
  });
  const window = { addEventListener() {}, scrollTo() {} };
  const context = vm.createContext({ document, window, testHost: host, console,
    setTimeout: callback => setImmediate(callback), clearTimeout: clearImmediate, setInterval() {} });
  vm.runInContext(bundle.outputFiles[0].text, context);
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
  await settle();

  assert.match(element("warnings").textContent, /配置读取失败/);
  assert.equal(element("groups").textContent, "");
  assert.equal(element("primary-action").disabled, true);
  host.catalog = healthy;
  handlers.visibilitychange();
  await settle();
  assert.equal(element("warnings").textContent, "");
  assert.match(element("groups").textContent, /本文件夹\s+1/);
  assert.equal(element("primary-action").disabled, false);

  element("library-tab").onclick();
  await settle();
  assert.match(element("library-status").textContent, /共 1 个技能/);
  host.catalog = failed;
  handlers.visibilitychange();
  await settle();
  assert.match(element("warnings").textContent, /配置读取失败/);
  assert.equal(element("groups").textContent, "");
  assert.equal(element("library-status").textContent, "");
  assert.equal(element("primary-action").disabled, true);

  host.catalog = healthy;
  handlers.visibilitychange();
  await settle();
  assert.equal(element("warnings").textContent, "");
  assert.match(element("library-status").textContent, /共 1 个技能/);
  assert.equal(element("primary-action").disabled, false);

  host.catalog = { ...healthy, skills: [] };
  handlers.visibilitychange();
  await settle();
  host.catalog = failed;
  handlers.visibilitychange();
  await settle();
  host.catalog = { ...healthy, skills: [] };
  handlers.visibilitychange();
  await settle();
  assert.equal(element("warnings").textContent, "");
  assert.equal(element("primary-action").disabled, false);

  host.catalog = healthy;
  handlers.visibilitychange();
  await settle();
  element("project-tab").onclick();
  const find = (root, label) => root.attributes["aria-label"] === label ? root :
    root.children.map(child => find(child, label)).find(Boolean);
  const remove = find(element("groups"), "从文件夹移除 示例技能");
  assert.ok(remove);
  host.catalog = failed;
  await remove.onclick();
  await settle();
  assert.match(element("warnings").textContent, /配置读取失败/);
  assert.equal(element("groups").textContent, "");
  assert.equal(element("primary-action").disabled, true);

  host.catalog = healthy;
  handlers.visibilitychange();
  await settle();
  const inspect = find(element("groups"), "查看 示例技能 详情");
  assert.ok(inspect);
  host.catalog = failed;
  await inspect.onclick();
  await settle();
  assert.match(element("warnings").textContent, /配置读取失败/);
  assert.equal(element("groups").textContent, "");

  host.catalog = { ...healthy, project: "", skills: [], canAssign: false,
    notice: "暂未读取到当前对话的文件夹，仍可查看和管理个人技能库。" };
  handlers.visibilitychange();
  await settle();
  assert.equal(element("project-name").textContent, "暂未读取到当前文件夹");
  assert.match(element("warnings").textContent, /个人技能库/);
  assert.equal(element("library-tab").disabled, false);
  assert.equal(element("primary-action").disabled, true);
  element("library-tab").onclick();
  await settle();
  assert.match(element("library-status").textContent, /共 1 个技能/);
  host.catalog = healthy;
  handlers.visibilitychange();
  await settle();
  element("project-tab").onclick();
  assert.match(element("groups").textContent, /本文件夹\s+1/);
  host.catalog = { ...healthy, project: "C:\\Users\\Example\\my-project" };
  handlers.visibilitychange();
  await settle();
  assert.equal(element("project-name").textContent, "my-project");

  const projectless = { ...healthy, project: "", skills: [], canAssign: false,
    notice: "暂未读取到当前对话的文件夹，仍可查看和管理个人技能库。" };
  host.catalog = projectless;
  vm.runInContext(bundle.outputFiles[0].text, context);
  await settle();
  assert.equal(element("library-tab").attributes["aria-pressed"], "true");
  assert.match(element("library-status").textContent, /共 1 个技能/);
  assert.match(element("warnings").textContent, /暂未读取到/);
  element("project-tab").onclick();
  assert.equal(element("primary-action").disabled, true);

  let connected = false, earlyLibraryCalls = 0;
  const callServerTool = host.callServerTool;
  host.callServerTool = async function(request) {
    if (!connected && request.name === "list_machine_skills") earlyLibraryCalls++;
    return callServerTool.call(this, request);
  };
  host.connect = async function() {
    this.ontoolresult({ structuredContent: this.catalog });
    await Promise.resolve();
    connected = true;
  };
  vm.runInContext(bundle.outputFiles[0].text, context);
  await settle();
  assert.equal(earlyLibraryCalls, 0);
  assert.equal(element("library-tab").attributes["aria-pressed"], "true");
  assert.match(element("library-status").textContent, /共 1 个技能/);
});
