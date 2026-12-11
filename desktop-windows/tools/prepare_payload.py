import argparse
import hashlib
import json
import shutil
import sqlite3
import zipfile
from collections import deque
from contextlib import closing
from pathlib import Path

from PIL import Image


BUILTINS = {
    "project_demo_crisis", "coffee_shop_complaint", "promo_outage_crisis",
    "first_week_assignment", "handover_review_crisis",
}
SEED_TABLES = {"_prisma_migrations", "PromptTemplate", "PromptBundle", "Scenario", "AssessmentInstallation"}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def find_package(issuer, name):
    for folder in (issuer, *issuer.parents):
        if folder.name != "node_modules":
            candidate = folder / "node_modules" / name
            if (candidate / "package.json").is_file():
                return candidate.resolve()
    return None


def ignore_dependencies(directory, names):
    folder = Path(directory)
    return {
        name for name in names
        if name in {"node_modules", ".git", ".github", ".npmrc", ".pnpm-store"}
        or name.startswith(".env")
        or name.endswith((".map", ".tmp", ".db", ".db-wal", ".sqlite"))
        or (folder.name == "dist" and name == "docs" and folder.parent.name == "next")
    }


def dependencies(source, target):
    """Materialize runtime packages as ordinary directories, preserving nested versions."""
    known = {}
    pending = deque()
    output_modules = target / "node_modules"

    def add(src, dst):
        if known.get(dst) == src:
            return
        if dst in known:
            raise ValueError(f"Conflicting staged dependencies: {dst.name}")
        known[dst] = src
        shutil.copytree(src, dst, dirs_exist_ok=True, ignore=ignore_dependencies)
        pending.append((src, dst))

    for name in read_json(source / "package.json")["dependencies"]:
        found = find_package(source, name)
        if not found:
            raise FileNotFoundError(f"Missing runtime dependency {name}")
        add(found, output_modules / name)

    while pending:
        src, dst = pending.popleft()
        manifest = read_json(src / "package.json")
        names = set(manifest.get("dependencies", {}))
        optional = set(manifest.get("optionalDependencies", {}))
        for name, attributes in manifest.get("peerDependenciesMeta", {}).items():
            if attributes.get("optional"):
                optional.add(name)
        names.update(manifest.get("peerDependencies", {}))
        for name in sorted(names | optional):
            # The desktop uses the webpack build and plain JS configuration.
            if name.startswith("@next/swc-"):
                continue
            found = find_package(src, name)
            if not found:
                if name in optional:
                    continue
                raise FileNotFoundError(f"Missing runtime dependency {manifest['name']} -> {name}")
            visible = None
            for folder in (dst, *dst.parents):
                visible = known.get(folder / "node_modules" / name)
                if visible:
                    break
            if visible == found:
                continue
            add(found, (dst / "node_modules" if visible else output_modules) / name)
    return len(known)


def inspect_seed(seed):
    with closing(sqlite3.connect(seed.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        tables = [table for table, in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        counts = {table: db.execute('SELECT COUNT(*) FROM "' + table.replace('"', '""') + '"').fetchone()[0] for table in tables}
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        assert all(not count for name, count in counts.items() if name not in SEED_TABLES)
        scenarios = dict(db.execute("SELECT id, assessmentVersion FROM Scenario"))
        assert set(scenarios) == BUILTINS
        assert scenarios["handover_review_crisis"] is None
        assert {version for version in scenarios.values() if version} == {"ge8-20261016.12"}
        return {"table_counts": counts, "builtin_versions": scenarios}


def prepare(build, scripts, frontend_name, payload_name):
    payload = build / payload_name
    frontend = build / frontend_name
    backend = build / "backend"
    app = payload / "resources/app"
    product = payload / "resources/product"
    ui = product / "frontend"
    api = product / "backend"
    if not (payload / "MACST-Desktop.exe").is_file():
        raise FileNotFoundError("Extract the verified Electron runtime first")
    shutil.copytree(scripts / "desktop", app, dirs_exist_ok=True)
    with Image.open(frontend / "public/prism.webp") as source:
        logo = source.convert("RGBA")
        logo.thumbnail((256, 256), Image.Resampling.LANCZOS)
        logo.save(app / "macst.png")
        logo.save(build / "macst.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    ui.mkdir(parents=True, exist_ok=True)
    for name in ["next.config.js", "package.json"]:
        shutil.copy2(frontend / name, ui / name)
    shutil.copytree(frontend / "public", ui / "public", dirs_exist_ok=True)
    next_build = ui / ".next"
    next_build.mkdir(exist_ok=True)
    for item in (frontend / ".next").iterdir():
        if item.is_file() and (item.name in {"BUILD_ID", "required-server-files.json"} or "manifest" in item.name):
            shutil.copy2(item, next_build / item.name)
    for directory in ["server", "static"]:
        shutil.copytree(
            frontend / ".next" / directory, next_build / directory, dirs_exist_ok=True,
            ignore=shutil.ignore_patterns("*.nft.json", "*.map"),
        )
    front_count = dependencies(frontend, ui)
    api.mkdir(parents=True, exist_ok=True)
    shutil.copy2(backend / "package.json", api / "package.json")
    shutil.copytree(backend / "dist/src", api / "src", dirs_exist_ok=True)
    back_count = dependencies(backend, api)
    prisma_source = backend / "node_modules/.prisma/client"
    shutil.copytree(
        prisma_source, api / "node_modules/.prisma/client", dirs_exist_ok=True,
        ignore=shutil.ignore_patterns("*.tmp*", "*.map"),
    )
    seed = backend / "prisma/baseline.db"
    seed_result = inspect_seed(seed)
    shutil.copy2(seed, product / "baseline.db")
    print(json.dumps({"frontend_packages": front_count, "backend_packages": back_count, **seed_result}, indent=2))


def archive(build, payload_name):
    payload = build / payload_name
    files = sorted(file for file in payload.rglob("*") if file.is_file())
    names = [file.relative_to(payload).as_posix() for file in files]
    for file, name in zip(files, names):
        assert not file.is_symlink() and file.resolve().is_relative_to(payload.resolve()), f"Nonportable path {name}"
        assert not any(part in {".git", ".npmrc", "logs"} or part.startswith(".env") for part in name.split("/")), name
        if file.suffix.lower() in {".db", ".sqlite", ".db3", ".log"}:
            assert name == "resources/product/baseline.db", name
    output = build / "payload.zip"
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
        for file, name in zip(files, names):
            bundle.write(file, name)
    with output.open("rb") as blob:
        digest = hashlib.file_digest(blob, "sha256").hexdigest()
    (build / "PayloadInfo.cs").write_text(
        'internal static class PayloadInfo { internal const string Id = "' + digest[:16] + '"; }\n',
        encoding="ascii",
    )
    print(json.dumps({
        "payload_sha256": digest, "files": len(files), "uncompressed_bytes": sum(f.stat().st_size for f in files),
        "compressed_bytes": output.stat().st_size, "max_relative_path": max(map(len, names)),
    }, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("build", type=Path)
    parser.add_argument("action", choices=["stage", "zip"])
    parser.add_argument("--frontend", default="frontend")
    parser.add_argument("--payload", default="payload")
    args = parser.parse_args()
    if args.action == "stage":
        prepare(args.build, Path(__file__).resolve().parents[1], args.frontend, args.payload)
    else:
        archive(args.build, args.payload)
