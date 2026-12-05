# Codex Skills 管理面板

在 Codex 对话侧栏查看和管理 Skills。面板跟随当前对话的文件夹，让你阅读技能、给文件夹添加技能，以及管理个人技能库。

## 能做什么

- **查看当前文件夹的技能**：Codex 提供对话目录时，面板会读取并跟随对应文件夹；同名技能合并展示，详情中可查看位置。暂未取得目录时，仍可管理个人技能库。
- **给文件夹添加技能**：将个人技能引用到当前文件夹，原技能仍保留在原处；移除引用不会删除原件。
- **管理个人技能库**：从本地文件夹、公开 GitHub 仓库，或 HTTPS 的技能文件和 ZIP 链接导入技能；删除的个人技能进入回收站，可恢复到原位置。
- **中文阅读**：在本机翻译英文技能说明和正文，也可以切换回原文；翻译不修改原始 `SKILL.md`。

面板以 Codex 当前可发现的技能为准，系统和其他插件提供的技能由各自的提供方管理。

## 本地安装

准备 Node.js 24 或更新版本、npm、Python 3、Git 和支持插件的 Codex。macOS 在项目根目录运行：

```bash
npm install
npm run build
codex plugin marketplace add "$(pwd)"
codex plugin add skills-panel@local-skills-panel
```

然后在 Codex 对话右侧的「打开」中选择「管理 Skills」。个人技能默认导入 `~/.codex/skills`，使用自定义 `CODEX_HOME` 时导入其对应的 `skills` 目录。

### Windows

在 Windows 上安装 Node.js、Python 3、Git 和 Codex CLI，并确认 PowerShell 中的 `node`、`python`、`git` 和 `codex` 命令可用。如果还没有 Codex CLI，可以运行 `npm install -g @openai/codex` 安装。然后在项目根目录运行：

```powershell
npm install
npm run build
codex plugin marketplace add (Get-Location).Path
codex plugin add skills-panel@local-skills-panel
```

重新打开 Codex，在对话右侧的「打开」中选择「管理 Skills」。Windows 使用目录联接引用技能，原文件保留在原处。Windows 自动测试已覆盖技能管理和路径处理，Codex 侧栏尚未在真实 Windows 电脑上验证。

本机中文翻译需要额外准备语言包和运行环境。安装 [uv](https://docs.astral.sh/uv/getting-started/installation/) 和 [Ollama](https://ollama.com/download)，启动 Ollama 后，在项目根目录运行：

```bash
npm run setup:translation
```

该命令会准备本地翻译运行环境和语言包；如本机没有 `qwen2.5:3b`，还会通过 Ollama 下载它。Windows 上安装中文用途模型还需要 CMake 和 [Visual Studio C++ 构建工具](https://learn.microsoft.com/en-us/cpp/overview/acquire-msvc)，并选择「使用 C++ 的桌面开发」；首次安装会从源码编译 `llama-cpp-python`。

## 常见问题

如果更新插件后，旧对话的「管理 Skills」标签显示「未能显示」，关闭该标签，再通过右侧的「＋」和「打开」重新选择「管理 Skills」。已安装的技能和对话不受影响。

## 开发

```bash
npm test
npm run build
```

## 灵感来源

本项目的想法受到 [Skill-Manager](https://github.com/baixuezhuawa/Skill-Manager) 启发。原项目是面向多个 Agent 的桌面技能管理工具；本项目围绕 Codex 对话侧栏重新设计，采用插件形式，并根据自己的使用需求发展功能。感谢原项目带来的启发。
