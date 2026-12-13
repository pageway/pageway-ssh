#!/usr/bin/env python3
"""Stage a self-contained amd64 package with stdlib, then invoke dpkg-deb."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
DEPENDENCIES = "python3 (>= 3.11), openssh-server, iproute2, adduser, init-system-helpers, systemd"
PRE_DEPENDS = "debconf (>= 1.5)"
NOTICE = re.compile(r"^(?:(?:third[._ -]?party[._ -]?)?(?:licen[cs]es?|notices?)|copying|copyright|authors)(?:$|[._-])", re.I)


class BuildError(Exception):
    pass


def static_amd64(binary):
    with Path(binary).open("rb") as stream:
        header = stream.read(64)
        if len(header) != 64 or header[:7] != b"\x7fELF\x02\x01\x01":
            raise BuildError("Gateway must be a little-endian ELF64 binary.")
        values = struct.unpack("<16sHHIQQQIHHHHHH", header)
        if values[1] not in (2, 3) or values[2] != 62 or values[0][7] not in (0, 3):
            raise BuildError("Gateway must be a Linux amd64 executable.")
        offset, entry_size, count = values[5], values[9], values[10]
        size = Path(binary).stat().st_size
        if not count or entry_size != 56 or offset < 64 or offset + entry_size * count > size:
            raise BuildError("Invalid ELF program header table.")
        stream.seek(offset)
        for _ in range(count):
            fields = struct.unpack("<IIQQQQQQ", stream.read(entry_size))
            if fields[0] == 3:
                raise BuildError("Gateway has PT_INTERP; a static Linux executable is required.")
            if fields[2] + fields[5] > size:
                raise BuildError("ELF segment extends beyond the executable.")


def copy_file(source, target, mode=0o644):
    source, target = Path(source), Path(target)
    if source.is_symlink() or not source.is_file():
        raise BuildError(f"Missing or symlinked package input: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
    target.chmod(mode)


def copy_tree(source, target):
    source = Path(source)
    if source.is_symlink() or not source.is_dir():
        raise BuildError(f"Missing or symlinked asset directory: {source}")
    for item in sorted(source.rglob("*")):
        if item.is_symlink():
            raise BuildError(f"Symlinked package asset is not allowed: {item}")
        relative = item.relative_to(source)
        if item.is_dir():
            (target / relative).mkdir(parents=True, exist_ok=True)
        elif item.is_file():
            copy_file(item, target / relative)
        else:
            raise BuildError(f"Nonregular package asset: {item}")


def cargo_checkout_root(source):
    for candidate in (source, *source.parents):
        if (candidate / ".cargo-ok").is_file() and (candidate / ".git").is_dir():
            return candidate
    return None


def resolved_notice(path, checkout_root):
    if not path.is_symlink():
        return path
    if checkout_root is None:
        raise BuildError(f"Symlinked third-party notice is not allowed outside a Cargo Git checkout: {path}")
    try:
        resolved = path.resolve(strict=True)
        root = checkout_root.resolve(strict=True)
    except OSError as error:
        raise BuildError(f"Unresolvable third-party notice symlink: {path}") from error
    if not resolved.is_relative_to(root) or not resolved.is_file():
        raise BuildError(f"Third-party notice symlink must resolve to a regular file inside its Cargo Git checkout: {path}")
    return resolved


def notice_files(source, checkout_root=None):
    found = []
    for parent, directories, files in os.walk(source, followlinks=False):
        directories[:] = sorted(name for name in directories if name not in ("node_modules", "target", ".git"))
        for name in sorted(files):
            if NOTICE.match(name):
                path = Path(parent) / name
                if resolved_notice(path, checkout_root).stat().st_size:
                    found.append(path)
    return found


def copy_notices(source, destination, fallback=None, checkout_root=None):
    source = Path(source)
    notices = notice_files(source, checkout_root) if source.is_dir() else []
    if not notices and fallback is not None and fallback.is_dir():
        source = fallback
        checkout_root = None
        notices = notice_files(source)
    if not notices:
        suggestion = f"; provide full upstream notices in {fallback}" if fallback is not None else "; supply the licensed source tree or --extra-licenses"
        raise BuildError(f"No third-party license text found in {source}{suggestion}.")
    for notice in notices:
        copy_file(resolved_notice(notice, checkout_root), destination / notice.relative_to(source))


def collect_licenses(project, frontend, cargo_registry, libc_license, destination, extra=None):
    """Use locked source trees, not guessed SPDX texts; include a dependency superset."""
    crates = set()
    needs_git_metadata = False
    for relative in ("gateway/Cargo.lock", "crates/browser-ssh/Cargo.lock"):
        lock = tomllib.loads((project / relative).read_text(encoding="utf-8"))
        for crate in lock["package"]:
            if "source" not in crate:
                continue
            source = crate["source"]
            if source.startswith("registry+https://github.com/rust-lang/crates.io-index"):
                pass
            elif re.fullmatch(r"git\+https://github\.com/pageway/(?:russh|wasm-bindgen)\?rev=([0-9a-f]{40})#\1", source):
                needs_git_metadata = True
            else:
                raise BuildError(f"Unrecognized dependency source requires explicit licensing integration: {source}")
            crates.add((crate["name"], crate["version"], source))
    git_sources = {}
    if needs_git_metadata:
        for relative in ("gateway/Cargo.toml", "crates/browser-ssh/Cargo.toml"):
            result = subprocess.run(["cargo", "metadata", "--format-version", "1", "--locked", "--manifest-path", str(project / relative)],
                                    check=True, capture_output=True, text=True, encoding="utf-8")
            for package in json.loads(result.stdout)["packages"]:
                source = package.get("source")
                if source and source.startswith("git+"):
                    git_sources[(package["name"], package["version"], source)] = Path(package["manifest_path"]).parent
    index = []
    for name, version, crate_source in sorted(crates):
        if crate_source.startswith("registry+"):
            candidates = [path for path in cargo_registry.glob(f"*/{name}-{version}") if path.is_dir()]
        else:
            resolved = git_sources.get((name, version, crate_source))
            candidates = [resolved] if resolved is not None else []
        fallback = extra / "rust" / f"{name}-{version}" if extra is not None else None
        if len(candidates) > 1 or (not candidates and (fallback is None or not fallback.is_dir())):
            raise BuildError(f"Need one cached source for {name} {version} or full upstream notices via --extra-licenses/rust/{name}-{version}.")
        source = candidates[0] if candidates else fallback
        checkout_root = cargo_checkout_root(source) if candidates and not crate_source.startswith("registry+") else None
        metadata = tomllib.loads((source / "Cargo.toml").read_text(encoding="utf-8"))["package"] if (source / "Cargo.toml").is_file() else {}
        target = destination / "rust" / f"{name}-{version}"
        license_file = metadata.get("license-file")
        if license_file:
            path = source / license_file
            if not path.resolve().is_relative_to(source.resolve()):
                raise BuildError("Crate license-file escapes source directory.")
            copy_file(path, target / license_file)
        if notice_files(source, checkout_root) or not license_file:
            copy_notices(source, target, fallback, checkout_root)
        index.append({"kind": "rust", "name": name, "version": version, "source": crate_source,
                      "license": metadata.get("license", "see supplied notices"), "authors": metadata.get("authors", []),
                      "repository": metadata.get("repository")})
    frontend_root = frontend.parent
    lock = json.loads((frontend_root / "package-lock.json").read_text(encoding="utf-8"))
    if lock.get("lockfileVersion") not in (2, 3):
        raise BuildError("Frontend package-lock v2/v3 is required for license collection.")
    for relative, metadata in sorted(lock["packages"].items()):
        if not relative:
            continue
        if not relative.startswith("node_modules/") or ".." in Path(relative).parts:
            raise BuildError(f"Unsupported frontend dependency location: {relative}")
        # Build-only dependencies are also retained as a conservative attribution superset.
        source = frontend_root / relative
        if not source.is_dir():
            if metadata.get("optional"):
                continue
            raise BuildError(f"Missing frontend dependency source: {source}")
        installed = json.loads((source / "package.json").read_text(encoding="utf-8"))
        if installed.get("version") != metadata.get("version"):
            raise BuildError(f"Frontend dependency version differs from lock: {source}")
        package_name = relative.removeprefix("node_modules/")
        fallback = extra / "npm" / package_name / metadata["version"] if extra is not None else None
        copy_notices(source, destination / "npm" / package_name, fallback)
        index.append({"kind": "npm", "name": installed.get("name", relative), "version": metadata.get("version"),
                      "license": installed.get("license"), "author": installed.get("author"), "repository": installed.get("repository")})
    copy_file(libc_license, destination / "musl" / "COPYRIGHT")
    if extra is not None and (extra / "additional").is_dir():
        copy_tree(extra / "additional", destination / "additional")
    (destination / "index.json").write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def stage_package(stage, project, binary, frontend, version, cargo_registry, libc_license, extra=None, *, maintainer):
    if not re.fullmatch(r"[^<>\r\n]+ <[^\s<>@]+@[^\s<>@]+>", maintainer):
        raise BuildError("Maintainer must be a name and email address, without control characters.")
    if not re.fullmatch(r"[0-9][A-Za-z0-9.+~:-]*", version):
        raise BuildError("Invalid Debian version.")
    static_amd64(binary)
    if not (frontend / "index.html").is_file() or not (frontend / "trust.html").is_file():
        raise BuildError("Frontend dist must include index.html and trust.html.")
    if not any(frontend.rglob("*.wasm")):
        raise BuildError("Frontend dist must include the built browser SSH WASM assets.")
    if any(stage.iterdir()):
        raise BuildError("Package staging directory must be empty.")
    copy_file(binary, stage / "usr/bin/pageway-ssh", 0o755)
    copy_tree(frontend, stage / "usr/share/pageway-ssh/web")
    for name in ("detect_ssh.py", "prepare_ssh.py"):
        copy_file(project / "packaging" / name, stage / "usr/lib/pageway-ssh" / name, 0o755)
    copy_file(project / "packaging/pageway-ssh.service", stage / "lib/systemd/system/pageway-ssh.service")
    copy_file(project / "packaging/nginx.conf", stage / "usr/share/doc/pageway-ssh/examples/nginx.conf")
    copy_file(project / "LICENSE", stage / "usr/share/doc/pageway-ssh/copyright")
    collect_licenses(project, frontend, cargo_registry, libc_license, stage / "usr/share/doc/pageway-ssh/licenses", extra)
    control = stage / "DEBIAN"
    control.mkdir()
    installed_size = sum(item.stat().st_size for item in stage.rglob("*") if item.is_file()) // 1024 + 1
    (control / "control").write_text(
        f"Package: pageway-ssh\nVersion: {version}\nArchitecture: amd64\n"
        f"Section: net\nPriority: optional\nMaintainer: {maintainer}\n"
        f"Depends: {DEPENDENCIES}\nPre-Depends: {PRE_DEPENDS}\nInstalled-Size: {installed_size}\n"
        "Description: Unprivileged browser gateway to local OpenSSH\n"
        " Self-contained browser SSH client and Linux gateway. Installs and starts\n"
        " native OpenSSH only after explicit debconf confirmation and safety checks.\n", encoding="utf-8")
    for name in ("config", "preinst", "postinst", "prerm", "postrm"):
        copy_file(project / "packaging" / name, control / name, 0o755)
    copy_file(project / "packaging/templates", control / "templates")
    # Environment and CA/state are deliberately not shipped or package-owned.
    for directory in (stage, *[item for item in stage.rglob("*") if item.is_dir()]):
        directory.chmod(0o755)
    for file in stage.rglob("*"):
        if file.is_file() and not file.stat().st_mode & 0o111:
            file.chmod(0o644)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=ROOT / "gateway/target/x86_64-unknown-linux-musl/release/pageway-ssh")
    parser.add_argument("--frontend-dist", type=Path, required=True, help="Complete SSH frontend dist, with package-lock/node_modules in its parent")
    parser.add_argument("--version", help="Debian package version (defaults to VERSION)")
    parser.add_argument("--maintainer", required=True, help="Release maintainer in Debian Name <email> format")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cargo-registry", type=Path, default=Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry/src")
    libc = list((ROOT / ".tools").glob("zig-*/lib/libc/musl/COPYRIGHT"))
    parser.add_argument("--libc-license", type=Path, default=libc[0] if len(libc) == 1 else None)
    parser.add_argument("--extra-licenses", type=Path, default=ROOT / "packaging/licenses", help="Full upstream notice fallback directory: rust/name-version, npm/package/version, additional/")
    args = parser.parse_args()
    try:
        if args.libc_license is None:
            raise BuildError("Provide --libc-license pointing to the musl COPYRIGHT used by the static build.")
        output = args.output.absolute()
        if output.exists() or not output.parent.is_dir():
            raise BuildError("Output must be a new file in an existing directory.")
        tool = shutil.which("dpkg-deb")
        if tool is None:
            raise BuildError("dpkg-deb is required; run packaging on a Debian build host (no installation is performed).")
        version = args.version if args.version is not None else (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        with tempfile.TemporaryDirectory(prefix="pageway-ssh-deb-") as temporary:
            stage = Path(temporary)
            stage_package(stage, ROOT, args.binary.resolve(), args.frontend_dist.resolve(), version,
                          args.cargo_registry.resolve(), args.libc_license.resolve(), args.extra_licenses, maintainer=args.maintainer)
            subprocess.run([tool, "--root-owner-group", "--build", str(stage), str(output)], check=True)
        print(output)
    except (BuildError, OSError, ValueError, subprocess.CalledProcessError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
