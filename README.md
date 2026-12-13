# Codex Skills 管理面板

在 Codex 对话侧栏切换「主 Agent」和「当前工作区」。选择哪个位置，技能就装在哪里。来源只分「个人安装」和「官方自带」。

## 管理技能

- **主 Agent** 显示跨工作区使用的个人技能和 Codex 提供的技能。可按来源筛选，个人目录里的技能删除后可以从回收站恢复。
- **当前工作区** 跟随聊天所在文件夹。点「添加技能」可以直接导入到该文件夹的 `.agents/skills/`，也可以点「从主 Agent 复制」。两种方式都保存独立文件，修改一处不影响另一处。移出的技能可在「已移出工作区」恢复。旧版创建的链接继续可用，移出时保留原件。
- 两个位置都支持本地文件夹、公开 GitHub 仓库、HTTPS 技能文件和 ZIP。导入前会显示目标路径，同名目录不会被覆盖。
- 进入「从主 Agent 复制」时，面板根据工作区根目录的 `AGENTS.md`、`README.md` 或 `README` 开头内容、常见项目标识和文件类型，结合技能名称和说明生成推荐。资料会发送给当前聊天的 Codex 模型并消耗用量，是否复制由用户决定。
- 面板在本机翻译英文技能说明和正文。可切换回原文，原始 `SKILL.md` 保持不变。

「官方自带」包括 Codex 内置技能和随官方应用及运行环境分发的插件技能，其他条目归入「个人安装」。来源与作者分开显示，系统、插件和管理员管理的技能仍然只读。同一位置、同一来源内按技能名合并，详情中可查看具体目录。

## 本地安装

准备 Node.js 24 或更新版本、npm、Python 3、Git 和支持插件的 Codex。macOS 在项目根目录运行：

```bash
npm install
npm run build
codex plugin marketplace add "$(pwd)"
codex plugin add skills-panel@local-skills-panel
```

然后在 Codex 对话右侧的「打开」中选择「管理 Skills」。主 Agent 的个人技能默认导入 `~/.codex/skills`，使用自定义 `CODEX_HOME` 时导入其对应的 `skills` 目录。

### Windows

在 Windows 上安装 Node.js、Python 3、Git 和 Codex CLI，并确认 PowerShell 中的 `node`、`python`、`git` 和 `codex` 命令可用。如果还没有 Codex CLI，可以运行 `npm install -g @openai/codex` 安装。然后在项目根目录运行：

```powershell
npm install
npm run build
codex plugin marketplace add (Get-Location).Path
codex plugin add skills-panel@local-skills-panel
```

重新打开 Codex，在对话右侧的「打开」中选择「管理 Skills」。Windows 同样直接写入所选目录。Windows 自动测试已覆盖技能管理和路径处理，Codex 侧栏尚未在真实 Windows 电脑上验证。

本机中文翻译需要额外准备语言包和运行环境。安装 [uv](https://docs.astral.sh/uv/getting-started/installation/) 和 [Ollama](https://ollama.com/download)，启动 Ollama 后，在项目根目录运行：

```bash
npm run setup:translation
```

该命令会准备本地翻译运行环境和语言包；如本机没有 `qwen2.5:3b`，还会通过 Ollama 下载它。Windows 上安装中文用途模型还需要 CMake 和 [Visual Studio C++ 构建工具](https://learn.microsoft.com/en-us/cpp/overview/acquire-msvc)，并选择「使用 C++ 的桌面开发」；首次安装会从源码编译 `llama-cpp-python`。

## 常见问题

下载技能时可以点「取消」，已下载的临时文件会清理。开始写入目标目录后，取消按钮会暂时停用。

回收站会为原技能保留恢复位置，避免旧项目的链接指向新内容。要继续用原技能，请在回收站恢复。要同时保留两份，请给新技能的 `SKILL.md` 换一个 `name` 后再导入。

如果更新插件后，旧对话的「管理 Skills」标签显示「未能显示」，关闭该标签，再通过右侧的「＋」和「打开」重新选择「管理 Skills」。已安装的技能和对话不受影响。

如果重新打开后仍是旧版界面，先结束其他正在运行的任务，再完全退出并重新打开 Codex 所在的桌面应用（如果使用 ChatGPT 桌面应用，需要退出整个应用，而不只是关闭窗口），让桌面端重新加载已安装的插件。

## 开发

```bash
npm test
npm run build
```

## 灵感来源

本项目的想法受到 [Skill-Manager](https://github.com/baixuezhuawa/Skill-Manager) 启发。原项目是面向多个 Agent 的桌面技能管理工具；本项目围绕 Codex 对话侧栏重新设计，采用插件形式，并根据自己的使用需求发展功能。感谢原项目带来的启发。
