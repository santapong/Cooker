#!/usr/bin/env python3
"""Synchronize the reviewed, landing-only Cooker publication and its B3 master."""
import argparse
import hashlib
import json
import re
import sys
from tempfile import NamedTemporaryFile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "website"
LANDING = ROOT / "backend/internal/provider/vercel/landing"
FILES = LANDING / "files"
LOGO = "assets/cooker-b3.svg"
MASTER = ROOT / "frontend/src/assets/cooker-b3.svg"
SITE_ORIGIN = "https://cooker.draveniq.dev/"
PAGE_FILES = (
    "index.html", "styles.css", "kitchen.css", "kitchen-page.js", "kitchen-motion.js",
    "assets/cooker-theme.css", LOGO, "assets/cooker-kitchen-paths-v2.png",
    "assets/cooker-recipe-desk.png", "assets/cooker-service-pass.png",
)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def published_page_links(data):
    # The website serves these destinations. The embedded artifact contains just the landing.
    pattern = rb"""(["'])(docs\.html|workspace\.html)(#[^"'\s]*)?\1"""
    origin = SITE_ORIGIN.encode()
    return re.sub(pattern, lambda m: m[1] + origin + m[2] + (m[3] or b"") + m[1], data)


def publication():
    files = {name: (MASTER if name == LOGO else SITE / name).read_bytes() for name in PAGE_FILES}
    files["assets/favicon.svg"] = files[LOGO]
    for name in ("index.html", "kitchen-page.js"):
        files[name] = published_page_links(files[name])

    # Kitchen motion imports only this pinned module closure. Keep its license with it.
    vendor = SITE / "vendor/ogl"
    for name, digest in json.loads((vendor / "manifest.json").read_bytes()).items():
        path = (vendor / name).resolve()
        if not path.is_relative_to(vendor.resolve()) or path.suffix != ".js":
            raise ValueError(f"Invalid OGL input: {name}")
        data = path.read_bytes()
        if sha256(data) != digest:
            raise ValueError(f"OGL input differs from its pinned manifest: {name}")
        # The static publisher reserves every directory named functions for server code.
        # Relocate OGL's math helpers and only their relative ES module imports.
        published_name = name.replace("src/math/functions/", "src/math/operations/")
        data = data.replace(b"from './functions/", b"from './operations/")
        files["vendor/ogl/" + published_name] = data
    files["vendor/ogl/LICENSE.txt"] = (vendor / "LICENSE").read_bytes()

    entries = {k: {"bytes": len(v), "sha256": sha256(v)} for k, v in sorted(files.items())}
    digest = hashlib.sha256()
    for name, record in entries.items():
        digest.update(name.encode() + b"\0" + bytes.fromhex(record["sha256"]))
    manifest = {
        "source": "website", "brandSource": "frontend/src/assets/cooker-b3.svg",
        "build": "python3 scripts/sync-cooker-landing.py --write", "scope": "landing-only",
        "artifactSHA256": digest.hexdigest(), "files": entries,
    }
    return files, (json.dumps(manifest, indent=2) + "\n").encode()


def replace_file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    stream = NamedTemporaryFile(dir=path.parent, delete=False)
    temporary = Path(stream.name)
    try:
        with stream:
            stream.write(data)
        temporary.chmod(path.stat().st_mode & 0o777 if path.exists() else 0o644)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def sync(write):
    files, manifest = publication()
    expected = {FILES / name: data for name, data in files.items()}
    receipt = LANDING / "SOURCE.json"
    expected[SITE / LOGO] = files[LOGO]
    expected[receipt] = manifest
    previous = json.loads(receipt.read_bytes())["files"]
    obsolete = []
    for path in FILES.rglob("*"):
        if path.is_symlink():
            raise ValueError(f"Unexpected symbolic link in publication: {path}")
        if path.is_file() and path not in expected:
            name = path.relative_to(FILES).as_posix()
            if previous.get(name, {}).get("sha256") != sha256(path.read_bytes()):
                raise ValueError(f"Unrecognized file in generated landing: {name}")
            obsolete.append(path)
    changed = [p for p, data in expected.items() if not p.is_file() or p.read_bytes() != data]
    if not write and (obsolete or changed):
        for path in obsolete + changed:
            print(path.relative_to(ROOT), file=sys.stderr)
        raise SystemExit("Landing copies differ. Run scripts/sync-cooker-landing.py --write.")
    if write:
        for path in changed:
            if path != receipt:
                replace_file(path, expected[path])
        for path in obsolete:
            path.unlink()
        # Updating the receipt last keeps stale generated files recognizable after a retry.
        if receipt in changed:
            replace_file(receipt, manifest)
    print(f"B3 copies match across {len(files)} landing files ({sum(len(v) for v in files.values())} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="verify copies and publication manifest")
    mode.add_argument("--write", action="store_true", help="regenerate copies from reviewed sources")
    sync(parser.parse_args().write)
