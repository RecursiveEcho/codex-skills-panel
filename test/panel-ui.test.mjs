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

function buildPanel() {
  return build({
    entryPoints: ["src/panel.mjs"], bundle: true, platform: "browser", format: "iife", write: false,
    plugins: [{ name: "fixture-app", setup(builder) {
      builder.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({ path: "fixture", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export class App { constructor() { return globalThis.testHost; } }", loader: "js" }));
    } }]
  });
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
  const bundle = await buildPanel();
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
  assert.match(element("groups").textContent, /本工作区\s+1/);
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
  const remove = find(element("groups"), "移出工作区 示例技能");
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
    notice: "暂未读取到当前对话的文件夹，仍可管理主 Agent 的个人技能。" };
  handlers.visibilitychange();
  await settle();
  assert.equal(element("project-name").textContent, "暂未读取到当前文件夹");
  assert.match(element("warnings").textContent, /主 Agent/);
  assert.equal(element("library-tab").disabled, false);
  assert.equal(element("primary-action").disabled, true);
  element("library-tab").onclick();
  await settle();
  assert.match(element("library-status").textContent, /共 1 个技能/);
  host.catalog = healthy;
  handlers.visibilitychange();
  await settle();
  element("project-tab").onclick();
  assert.match(element("groups").textContent, /本工作区\s+1/);
  host.catalog = { ...healthy, project: "C:\\Users\\Example\\my-project" };
  handlers.visibilitychange();
  await settle();
  assert.equal(element("project-name").textContent, "my-project");

  const projectless = { ...healthy, project: "", skills: [], canAssign: false,
    notice: "暂未读取到当前对话的文件夹，仍可管理主 Agent 的个人技能。" };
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

test("library sources remain distinct from authors and only personal entries offer deletion", async () => {
  const elements=new Map(), element=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const document={documentElement:{style:{}},getElementById:element,createElement:()=>new Element(),addEventListener(){}};
  const row=(name,group,props)=>({name,group,file:"/skills/"+name+"/SKILL.md",description:"示例",hasPurpose:true,locationCount:1,...props});
  const skills=[row("个人测试","personal",{linked:true,root:"/skills"}),
    row("内置测试","system",{scope:"system"}),row("插件测试","plugin",{pluginId:"docs@openai-primary-runtime"}),
    row("其他厂商","plugin",{pluginId:"other@openai-curated-remote",author:"OpenAI"})];
  const host={async connect(){},getHostContext(){return {};},async callServerTool({name,arguments:args}){
    if(name==="skills_context")return {structuredContent:{project:"",skills,warnings:[]}};
    assert.equal(name,"list_machine_skills");
    assert.equal(args.place,"main");
    const rows=args.category==="官方自带"?skills.slice(1,3):skills;
    return {structuredContent:{skills:rows,total:4,matched:rows.length,offset:0,sourceCounts:{"个人安装":2,"官方自带":2}}};
  }};
  const bundle=await buildPanel();
  vm.runInNewContext(bundle.outputFiles[0].text,{document,window:{addEventListener(){}},testHost:host,
    setTimeout,clearTimeout,setInterval(){}});
  await new Promise(resolve=>setImmediate(resolve));
  const rows=()=>element("groups").children[0].children[0].children;
  assert.deepEqual(rows().map(r=>r.children.length),[2,1,1,1]);
  assert.match(element("groups").textContent,/个人测试个人安装.*内置测试官方自带.*插件测试官方自带.*其他厂商个人安装/);
  assert.doesNotMatch(element("groups").textContent,/1 个位置/);
  const del=rows()[0].children[1].children[0];
  assert.equal(del.attributes["aria-label"],"删除 个人测试");
  del.onclick();
  assert.match(element("confirm-impact").textContent,/原文件会保留/);
  element("category").value="官方自带";element("category").onchange();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(element("confirm-box").hidden,true);
  assert.equal(rows().length,2);
  assert.match(element("library-status").textContent,/找到 2 个技能/);
});

test("recommendations follow the active folder, leave the list usable, and add the selected skill", async () => {
  const elements=new Map(), element=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const handlers={};
  const document={hidden:false,documentElement:{style:{}},getElementById:element,createElement:()=>new Element(),
    addEventListener:(name,handler)=>{handlers[name]=handler;}};
  const skill=(name)=>({name,zhName:name,zhDescription:"技能说明",hasPurpose:true,description:"技能说明",
    file:`/fixture/library/${name}/SKILL.md`,group:"personal",registered:true,enabled:true,skillId:name,locationCount:1});
  const a=skill("A 技能"),b=skill("B 技能");
  const context=(project,row)=>({project,contextId:project,skills:[row],warnings:[],canAssign:true});
  let resolveOld,failRecommendation=false;
  const oldRecommendation=new Promise(resolve=>{resolveOld=resolve;});
  const host={catalog:context("/fixture/a",a),
    async connect(){},getHostContext(){return {};},
    async callServerTool({name,arguments:args}){
      if(name==="skills_context")return {structuredContent:this.catalog};
      if(name==="list_machine_skills")return {structuredContent:{skills:this.catalog.skills.filter(r=>r.group==="personal"),total:1,matched:1,offset:0}};
      if(name==="recommend_project_skills"){
        if(args.project==="/fixture/a")return oldRecommendation;
        if(failRecommendation)return {isError:true,content:[{type:"text",text:"模型暂不可用"}]};
        return {structuredContent:{skills:[{...b,reason:"适合处理 B 项目",evidence:"B 项目的工作",evidenceFile:"AGENTS.md"}],notice:""}};
      }
      if(name==="set_project_skill"){
        assert.equal(args.project,"/fixture/b");assert.equal(args.file,b.file);assert.equal(args.action,"add");
        this.catalog={...this.catalog,skills:[{...b,conflict:true},
          {...b,group:"project",file:"/fixture/b/.agents/skills/b/SKILL.md",linked:false}]};
        return {structuredContent:this.catalog};
      }
      throw Error("Unexpected tool "+name);
    }
  };
  const bundle=await build({entryPoints:["src/panel.mjs"],bundle:true,platform:"browser",format:"iife",write:false,
    plugins:[{name:"fixture-app",setup(builder){
      builder.onResolve({filter:/^@modelcontextprotocol\/ext-apps$/},()=>({path:"fixture",namespace:"fixture"}));
      builder.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"export class App { constructor() { return globalThis.testHost; } }",loader:"js"}));
    }}]});
  const window={addEventListener(){},scrollTo(){}};
  const ctx=vm.createContext({document,window,testHost:host,console,setTimeout:callback=>setImmediate(callback),clearTimeout:clearImmediate,setInterval(){}});
  vm.runInContext(bundle.outputFiles[0].text,ctx);
  const settle=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
  const find=(root,label)=>root.attributes["aria-label"]===label?root:root.children.map(child=>find(child,label)).find(Boolean);
  await settle();element("primary-action").onclick();element("copy-action").onclick();await settle();
  assert.match(element("groups").textContent,/正在分析适合的技能/);
  assert.ok(find(element("groups"),"复制到工作区 A 技能"));

  host.catalog=context("/fixture/b",b);handlers.visibilitychange();await settle();
  resolveOld({structuredContent:{skills:[{...a,reason:"旧目录的推荐",evidence:"A 项目的工作",evidenceFile:"AGENTS.md"}],notice:""}});
  await settle();assert.doesNotMatch(element("groups").textContent,/旧目录的推荐/);
  element("primary-action").onclick();element("copy-action").onclick();await settle();
  assert.match(element("groups").textContent,/适合处理 B 项目/);
  assert.match(element("groups").textContent,/AGENTS.md：B 项目的工作/);
  const add=find(element("groups").children[0],"复制到工作区 B 技能");assert.ok(add);
  await add.onclick();await settle();
  assert.match(element("groups").textContent,/推荐的技能已添加/);
  assert.match(element("status").textContent,/已将「B 技能」复制到 b/);

  failRecommendation=true;await element("refresh").onclick();await settle();
  assert.match(element("groups").textContent,/推荐暂不可用：模型暂不可用/);
  assert.match(element("groups").textContent,/B 技能/);
});

test("cancel before a late download reply prevents installation, and retry commits once", async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const document = { hidden:false, documentElement:{style:{}}, getElementById:element,
    createElement:()=>new Element(), addEventListener(){} };
  const catalog = {project:"",skills:[],warnings:[],canAssign:false};
  const download = Promise.withResolvers(), commits = [];
  let signal, preparing, cancelled;
  const host = {
    async connect(){}, getHostContext(){return {};},
    async callServerTool({name,arguments:args},options) {
      if (name === "skills_context") return {structuredContent:catalog};
      if (name === "list_machine_skills") return {structuredContent:{skills:[],matched:0,total:0}};
      if (name === "cancel_skill_import") {
        cancelled=args.ticket;
        return {structuredContent:{cancelled:true}};
      }
      assert.equal(args.place,"main");
      if (args.prepare) {
        preparing = args.prepare;
        signal = options.signal;
        // A host can return a late result even after the panel has cancelled.
        return download.promise;
      }
      commits.push({ticket:args.ticket,cancelDisabled:element("cancel-import").disabled});
      return {structuredContent:catalog};
    }
  };
  const bundle = await buildPanel();
  vm.runInNewContext(bundle.outputFiles[0].text, {document,window:{addEventListener(){}},
    testHost:host,AbortController,crypto,setTimeout,clearTimeout,setInterval(){}});
  await new Promise(resolve=>setImmediate(resolve));
  const submit = () => {
    element("primary-action").onclick();
    element("import-path").value="https://example.test/example.zip";
    return element("import-form").onsubmit({preventDefault(){}});
  };
  const pending = submit();
  element("cancel-import").onclick();
  download.resolve({structuredContent:{ticket:"prepared",choices:["one"]}});
  await pending;
  assert.equal(signal.aborted,true);
  assert.ok(preparing);
  assert.equal(cancelled,preparing);
  assert.deepEqual(commits,[]);
  assert.equal(element("import-form").hidden,true);
  assert.match(element("status").textContent,/已取消/);
  await submit();
  assert.deepEqual(commits,[{ticket:"prepared",cancelDisabled:true}]);
  assert.match(element("status").textContent,/已导入/);
});
