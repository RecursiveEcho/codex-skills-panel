"""Provision the offline English-to-Chinese model outside every skill folder."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile

DATA = Path.home() / ".local/share/codex-skills-panel/translation"
RELEASE = "en-zh-1.9"
URL = ("https://data.argosopentech.com/argospm/v1/translate-en_zh-1_9.argosmodel"
       if os.name == "nt" else "https://argos-net.com/v1/translate-en_zh-1_9.argosmodel")
SHA256 = "433e7c4f034d87fbe2353161e05f18646d7999452f801a4e1f0378522b9850ab"
FILES = ["metadata.json", "README.md", "sentencepiece.model", "model/model.bin", "model/shared_vocabulary.json", "model/config.json"]


def install(archive):
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    DATA.chmod(0o700)
    python = DATA / ("venv/Scripts/python.exe" if os.name == "nt" else "venv/bin/python")
    if not python.exists():
        subprocess.run(["uv", "venv", "--python", "3.12", str(python.parents[1])], check=True)
    subprocess.run(["uv", "pip", "install", "--only-binary", ":all:", "--python", str(python),
                    "ctranslate2==4.9.1", "sentencepiece==0.2.3"], check=True)
    subprocess.run(["uv", "pip", "install", "--python", str(python), "--no-binary", "llama-cpp-python",
                    "llama-cpp-python==0.3.16"], check=True,
                   env={**os.environ, "CMAKE_BUILD_PARALLEL_LEVEL":"4"})
    weights = Path(os.environ.get("OLLAMA_MODELS") or Path.home() / ".ollama/models")
    if not (weights / "manifests/registry.ollama.ai/library/qwen2.5/3b").is_file():
        subprocess.run(["ollama", "pull", "qwen2.5:3b"], check=True)
    model = DATA / RELEASE
    marker = model / ".package-sha256"
    if marker.is_file() and marker.read_text().strip() == SHA256 and all((model / f).is_file() for f in FILES):
        return
    with tempfile.TemporaryDirectory(dir=DATA) as scratch:
        tmp = Path(scratch)
        if not archive:
            archive = tmp / "translation.zip"
            with urllib.request.urlopen(URL, timeout=90) as response, archive.open("wb") as out:
                shutil.copyfileobj(response, out)
        with archive.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != SHA256:
                raise ValueError("英中语言包校验失败")
        with zipfile.ZipFile(archive) as package:
            for name in FILES:
                dest = tmp / RELEASE / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                with package.open("translate-en_zh-1_9/" + name) as source, dest.open("wb") as out:
                    shutil.copyfileobj(source, out)
        model.mkdir(exist_ok=True)
        for name in FILES:
            (model / name).parent.mkdir(parents=True, exist_ok=True)
            (tmp / RELEASE / name).replace(model / name)
        marker.write_text(SHA256)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path)
    install(parser.parse_args().archive)
    print("本机英中翻译已就绪。")
