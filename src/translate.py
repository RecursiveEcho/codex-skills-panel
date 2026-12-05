"""Translate display text locally. The worker receives strings, never skill file paths."""
import json
import re
import sys
from pathlib import Path

import ctranslate2
import sentencepiece

MODEL = Path(sys.argv[1]) / "en-zh-1.9"
tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(MODEL / "sentencepiece.model"))
engine = ctranslate2.Translator(str(MODEL / "model"), device="cpu", compute_type="int8", intra_threads=4, inter_threads=1)
han = re.compile(r"[\u3400-\u9fff]")
word = re.compile(r"[A-Za-z]{2,}")
terms = {
    "pitch decks": "路演演示文稿", "pitch deck": "路演演示文稿", "slide decks": "演示文稿", "slide deck": "演示文稿",
    "slides": "幻灯片", "speaker notes": "演讲者备注",
    "1:1 visual fidelity": "与设计稿一致的视觉效果", "visual fidelity": "对原设计的还原程度", "fix plan": "修复方案",
    "github stars": "GitHub 星标", "pull requests": "拉取请求", "pull request": "拉取请求", "prs": "拉取请求", "pr": "拉取请求",
    "repositories": "代码仓库", "repository": "代码仓库", "repos": "代码仓库", "repo": "代码仓库",
    "leaderboard": "排行榜", "package manager": "包管理器", "key commands": "常用命令", "skills cli": "技能命令行工具",
    "agent skills": "智能体技能", "agents": "智能体", "agent": "智能体", "skills": "技能", "skill": "技能",
    "source code": "源代码", "source files": "源文件", "command line": "命令行", "command-line": "命令行",
    "frontend": "前端", "backend": "后端", "tooltips": "工具提示", "worktree": "工作树",
}
brands = "Codex OpenAI ChatGPT GitHub GitLab JavaScript TypeScript Python Markdown YAML JSON SQL MCP CLI API SDK IDE PDF Excel Word PowerPoint Playwright Ollama Remotion Figma React npm pnpm DevOps TGA Chromium Tailwind Docker Kubernetes Hindsight Git CSS HTML SVG UI UX ASAR APK URLs URL LLM Sentry CodeGraph Claude Cursor Tabbit OpenYida".split()
technical = sorted([*terms, *brands], key=len, reverse=True)
literal = re.compile(
    r"`+[^`\n]+`+|https?://[^\s<>\])]+|\$\{[^}\n]+\}|\$[A-Z_][A-Z0-9_]*|"
    r"(?:[~./]|[\w@.-]+/)[\w@./{}*~-]*[/][\w@./{}*~-]+|(?:\.{0,2}/|~/)[\w@./{}*~-]+|"
    r"\b[\w.-]+\.(?:md|jsonl?|ya?ml|toml|[cm]?jsx?|tsx?|py|sh|css|html?|xml|csv|pdf|docx|xlsx|pptx|png|svg)\b|"
    r"(?<!\w)--[\w-]+|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\b[a-z][A-Za-z0-9]*_[\w]+\b|"
    r"\"[a-z0-9][a-z0-9 -]{0,24}\"|\b(?i:" + "|".join(re.escape(s) for s in technical) + r")\b"
)
fragments = {"the":"该", "a":"一个", "an":"一个", "or":"或", "and":"和", "use":"使用", "run":"运行",
             "key commands:":"常用命令", "example response:":"回复示例", "browse skills at:":"技能目录", "getting started":"快速开始"}
command = re.compile(r"^(?:\$ |(?:npm (?:run |install|ci|test)|pnpm (?:run |install|test)|git (?:add|commit|diff|status|clone|checkout|push)|python3? [\w./~-]+\.py|npx [\w@/-]+)(?:\s|$))")
chinese_punctuation = str.maketrans({",": "，", ";": "；", ":": "：", "?": "？", "!": "！"})


def clean(hypothesis):
    text = "".join(hypothesis).replace("▁", " ").strip()
    text = re.sub(r"\s+([，。；：？！,.?!;])", r"\1", text)
    text = re.sub(r"(?<=[\u3400-\u9fff])[,;:?!]|[,;:?!](?=[\u3400-\u9fff])", lambda m: m[0].translate(chinese_punctuation), text)
    return re.sub(r"\.(?=$)|(?<=[\u3400-\u9fff])\.(?=\s)", "。", text) if han.search(text) else text


def infer(sentences):
    if not sentences:
        return []
    pieces = tokenizer.encode(sentences, out_type=str)
    result = engine.translate_batch(pieces, beam_size=3, max_batch_size=640, batch_type="tokens",
                                    max_input_length=0, max_decoding_length=320)
    return [clean(item.hypotheses[0]) for item in result]


def chunks(text):
    """Bound source lengths without truncating text; keep line breaks and Chinese spans intact."""
    mixed = bool(han.search(text))
    for part in re.split(r"(\n+|[\u3400-\u9fff\u3000-\u303f\uff01-\uff65]+)", text):
        if not part:
            continue
        if not word.search(part) or mixed and len(word.findall(part)) < 3 or command.match(part.strip()):
            yield part, False
            continue
        for sentence in re.split(r"(?<=[.!?])(?=\s+[A-Z])", part):
            start = 0
            while len(sentence) - start > 450:
                end = sentence.rfind(" ", start + 1, start + 450)
                if end == -1:
                    end = sentence.find(" ", start + 450)
                if end == -1:
                    break
                yield sentence[start:end], True
                start = end + 1
            if start < len(sentence):
                yield sentence[start:], True


def translate(strings):
    slots, work, masks = [], [], []
    for text in strings:
        out = []
        for part, wanted in chunks(text):
            core = part.strip()
            if not wanted or not core:
                out.append(part)
                continue
            exact = fragments.get(core.casefold())
            if exact is not None or not word.search(literal.sub("", core)):
                localized = exact if exact is not None else literal.sub(lambda m: terms.get(m[0].casefold(), m[0]), core)
                out.extend([part[:len(part)-len(part.lstrip())], localized, part[len(part.rstrip()):]])
                continue
            protected = []
            prefix = "K"
            while "[" + prefix in core:
                prefix += "K"
            def mask(m):
                key = "[" + prefix + str(71 + len(protected)) + "]"
                protected.append((key, terms.get(m[0].casefold(), m[0])))
                return key
            masked = literal.sub(mask, core)
            idx = len(work)
            work.append(masked)
            masks.append((core, protected))
            out.extend([part[:len(part)-len(part.lstrip())], idx, part[len(part.rstrip()):]])
        slots.append(out)
    translations = infer(work)
    for i, (core, protected) in enumerate(masks):
        result = translations[i]
        if all(result.count(key) == 1 for key, _ in protected):
            for key, value in protected:
                result = result.replace(key, value)
        else:
            # Some sentences drop a placeholder. Preserve literal spans exactly.
            slices, prose = [], []
            start = 0
            for m in literal.finditer(core):
                slices.extend([len(prose), terms.get(m[0].casefold(), m[0])])
                prose.append(core[start:m.start()])
                start = m.end()
            slices.append(len(prose))
            prose.append(core[start:])
            natural = [n for n, s in enumerate(prose) if word.search(s)]
            converted = infer([prose[n].strip() for n in natural])
            for n, zh in zip(natural, converted):
                s = prose[n]
                prose[n] = s[:len(s)-len(s.lstrip())] + zh + s[len(s.rstrip()):]
            result = "".join(prose[s] if isinstance(s, int) else s for s in slices)
        if not result.strip():
            raise ValueError("本机模型返回了空译文")
        translations[i] = result
    return ["".join(translations[v] if isinstance(v, int) else v for v in out) for out in slots]


for line in sys.stdin:
    try:
        reply = {"values": translate(json.loads(line))}
    except Exception as error:
        reply = {"error": str(error)}
    print(json.dumps(reply, ensure_ascii=False), flush=True)
