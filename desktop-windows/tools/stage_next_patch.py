import base64
import hashlib
import json
import shutil
import sys
import tarfile
import urllib.parse
import urllib.request
from pathlib import Path


def registry_package(name, version, output, download_root):
    package_name = urllib.parse.quote(name, safe="")
    metadata_url = f"https://registry.npmjs.org/{package_name}/{version}"
    with urllib.request.urlopen(metadata_url, timeout=25) as reply:
        data = json.load(reply)
    if data["name"] != name or data["version"] != version:
        raise ValueError("Unexpected registry package version")
    dist = data["dist"]
    archive_url = urllib.parse.urlsplit(dist["tarball"])
    assert archive_url.netloc == "registry.npmjs.org" and archive_url.scheme == "https"
    archive = download_root / (name.replace("/", "-") + "-" + version + ".tgz")
    if not archive.is_file():
        temp = archive.with_suffix(".part")
        with urllib.request.urlopen(dist["tarball"], timeout=40) as reply, temp.open("wb") as file:
            shutil.copyfileobj(reply, file)
        temp.replace(archive)
    with archive.open("rb") as blob:
        integrity = "sha512-" + base64.b64encode(hashlib.file_digest(blob, "sha512").digest()).decode("ascii")
    if integrity not in dist["integrity"].split():
        raise ValueError("Package integrity mismatch")
    output.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:gz") as tar:
        for item in tar:
            if item.name == "package" and item.isdir():
                continue
            if not item.name.startswith("package/") or not (item.isfile() or item.isdir()):
                raise ValueError("Unexpected package archive entry")
            item.name = item.name[len("package/"):]
            tar.extract(item, output, filter="data")
    print(f"{name} {version} {integrity}")


def modules(root):
    for child in sorted(root.iterdir()):
        if child.name.startswith(".") or not child.is_dir():
            continue
        if child.name.startswith("@"):
            for scoped in sorted(child.iterdir()):
                if (scoped / "package.json").is_file():
                    yield child.name + "/" + scoped.name, scoped.resolve()
        elif (child / "package.json").is_file():
            yield child.name, child.resolve()


build = Path(sys.argv[1]).resolve()
version = sys.argv[2]
old = build / "frontend"
stage = build / "frontend-patched"
stage.mkdir(exist_ok=True)
for name in ["package.json", "next.config.js", "components.json", "next-env.d.ts", "postcss.config.mjs", "tsconfig.json"]:
    shutil.copy2(old / name, stage / name)
for name in ["src", "public"]:
    shutil.copytree(old / name, stage / name, dirs_exist_ok=True)

downloads = build.parent / "downloads"
local_modules = stage / "node_modules"
updated = {"next", "@next/env", "@next/swc-win32-x64-msvc"}
for name in sorted(updated):
    registry_package(name, version, local_modules / name, downloads)

manifest_file = stage / "package.json"
manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
manifest["dependencies"]["next"] = version
manifest_file.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

references = dict(modules(old / "node_modules"))
nested_dependencies = dict(modules(references["next"].parent))
links = {str(local_modules / name): str(src) for name, src in references.items() if name not in updated}
next_manifest = json.loads((local_modules / "next/package.json").read_text(encoding="utf-8"))
for name in next_manifest["dependencies"]:
    if name in updated:
        continue
    dependency = nested_dependencies.get(name) or references.get(name)
    if not dependency:
        raise ValueError("Missing Next.js dependency " + name)
    links[str(local_modules / "next/node_modules" / name)] = str(dependency)
(build / "frontend-patched-links.json").write_text(json.dumps(links, ensure_ascii=False), encoding="utf-8")
