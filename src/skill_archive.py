"""List skill folders or extract one selected folder, without following archive links."""
import json
import shutil
import stat
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

mode, archive, wrapped = sys.argv[1:4]
with ZipFile(archive) as bundle:
    files = []
    for entry in bundle.infolist():
        if entry.is_dir():
            continue
        name = PurePosixPath(entry.filename)
        if name.is_absolute() or ".." in name.parts or "\\" in entry.filename:
            raise ValueError("压缩包包含越界路径")
        parts = name.parts[1:] if wrapped == "github" else name.parts
        if parts and ".git" not in parts:
            files.append((PurePosixPath(*parts), entry))
    candidates = sorted({str(name.parent) for name, entry in files if name.name == "SKILL.md" and not stat.S_ISLNK(entry.external_attr >> 16)})
    if mode == "list":
        print(json.dumps(candidates))
    else:
        chosen, dest = sys.argv[4:6]
        if chosen not in candidates:
            raise ValueError("技能目录已变化")
        folder = PurePosixPath(chosen)
        total = 0
        for name, entry in files:
            try:
                rel = name.relative_to(folder)
            except ValueError:
                continue
            if stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError("技能包含文件链接，请从本地检出目录导入")
            total += entry.file_size
            if total > 256 * 1024 * 1024:
                raise ValueError("单个技能解压后超过 256 MB")
            target = Path(dest).joinpath(*rel.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(entry) as src, target.open("xb") as out:
                shutil.copyfileobj(src, out)
            if entry.external_attr >> 16 & 0o111:
                target.chmod(0o755)
