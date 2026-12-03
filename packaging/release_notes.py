#!/usr/bin/env python3
import argparse
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def version_section(filename, version):
    changelog = (ROOT / filename).read_text(encoding="utf-8").replace("\r\n", "\n")
    pattern = rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)"
    match = re.search(pattern, changelog, re.MULTILINE | re.DOTALL)
    if match is None or not match.group(1).strip():
        raise ValueError(f"{filename} has no section for VERSION {version}")
    return match.group(1).strip()


def main():
    parser = argparse.ArgumentParser(description="Generate bilingual GitHub Release notes from the changelogs.")
    parser.add_argument("output", nargs="?", default="release-notes.md")
    args = parser.parse_args()
    version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    english = version_section("CHANGELOG.md", version)
    chinese = version_section("CHANGELOG.zh-CN.md", version)
    notes = f"{english}\n\n<details>\n<summary>简体中文</summary>\n\n{chinese}\n\n</details>\n"
    output = Path(args.output)
    output.write_text(notes, encoding="utf-8", newline="\n")
    print(notes, end="")


if __name__ == "__main__":
    main()
