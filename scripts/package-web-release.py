#!/usr/bin/env python3
"""Package the Expo export without source, credentials or native build files."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile

root = Path(__file__).resolve().parent.parent
sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
if not re.fullmatch("[a-f0-9]{40}", sha) or len(sys.argv) != 2:
    sys.exit("Usage: python3 scripts/package-web-release.py /absolute/runtime.tar.gz")
dist = root / "dist"
if not (dist / "index.html").is_file():
    sys.exit("Build the web export first")
shutil.copyfile(root / "NOTICE.md", dist / "NOTICE.md")
(dist / "__release.json").write_text(json.dumps({"commit": sha}) + "\n")

files = []
for item in sorted(dist.rglob("*")):
    if item.is_symlink():
        sys.exit("Release contains a symbolic link")
    if item.is_file():
        files.append(item)


def hash_entry(item):
    with item.open("rb") as file:
        return f"{hashlib.file_digest(file, 'sha256').hexdigest()}  {item.relative_to(root)}\n"


workers = min(8, os.cpu_count() or 1)
with ThreadPoolExecutor(max_workers=workers) as pool:
    entries = list(pool.map(hash_entry, files))
manifest = "".join(entries).encode()


def write_tar(archive):
    archive.add(dist, arcname="dist")
    info = tarfile.TarInfo("SHA256SUMS")
    info.size = len(manifest)
    info.mode = 0o644
    archive.addfile(info, io.BytesIO(manifest))


out_path = Path(sys.argv[1])
pigz = shutil.which("pigz")
if pigz:
    # Parallel gzip produces a standard RFC 1952 stream ~10x faster than Python's single-threaded zlib.
    with out_path.open("wb") as out_file:
        proc = subprocess.Popen([pigz, "-6", "-c"], stdin=subprocess.PIPE, stdout=out_file)
        assert proc.stdin is not None
        try:
            with tarfile.open(fileobj=proc.stdin, mode="w|") as archive:
                write_tar(archive)
        finally:
            proc.stdin.close()
        if proc.wait() != 0:
            sys.exit(f"pigz exited with status {proc.returncode}")
else:
    # Most assets (fonts, WebP, Rive, pre-gzipped tafsir/db) are already compressed; level 3 is
    # nearly 3x faster than level 9 with almost identical archive size.
    with tarfile.open(out_path, "w:gz", compresslevel=3) as archive:
        write_tar(archive)

print(json.dumps({"commit": sha, "files": len(entries), "bytes": out_path.stat().st_size}))
