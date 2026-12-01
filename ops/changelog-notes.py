#!/usr/bin/env python3
"""Print the CHANGELOG.md section for a given version, for use as GitHub Release
notes. Matches the Keep-a-Changelog heading `## [<version>]...` and emits every
line up to (but not including) the next `## ` heading.

Each `### ` entry folds into a <details> block titled with its heading, so the
release page opens as a short list of what changed and the full write-up is one
click away. Text above the first `### ` stays in view.

Usage: ops/changelog-notes.py 0.2.0 [path/to/CHANGELOG.md]
Exit 0 with the section on stdout. Exit 1, with why on stderr and nothing on
stdout, when the version has no section or an empty one, or when the notes it
would print pass MAX_CHARS characters (GitHub refuses a release body of more than
125,000): the release workflow then stops before it publishes (the changelog is
renamed in the release pull request, see RELEASING.md)."""
import html
import re
import sys

# Most characters of the notes printed: under the 125,000 GitHub takes in a release body.
MAX_CHARS = 120_000


def section(changelog: str, version: str) -> str:
    lines = changelog.splitlines()
    # Accept "## [0.2.0]", "## [0.2.0] - 2026-07-18", tolerate a leading 'v'.
    v = version.lstrip("v")
    head = re.compile(r"^##\s*\[v?" + re.escape(v) + r"\]")
    out, capturing = [], False
    for line in lines:
        if head.match(line):
            capturing = True
            continue
        if capturing and re.match(r"^##\s", line):
            break
        if capturing:
            out.append(line)
    return "\n".join(out).strip()


def summary(title: str) -> str:
    # <summary> sits inside an HTML block, where GitHub does not render
    # Markdown: escape the heading and turn its `code` spans into <code>.
    parts = re.split(r"`([^`]*)`", title)
    return "".join(
        f"<code>{html.escape(p, quote=False)}</code>" if i % 2 else html.escape(p, quote=False)
        for i, p in enumerate(parts)
    )


def fold(body: str) -> str:
    out, title, entry = [], None, []

    def flush():
        if title is None:
            return
        # GitHub needs a blank line after </summary> and before </details>
        # to render the Markdown inside.
        text = "\n".join(entry).strip("\n")
        out.append(f"<details>\n<summary><b>{summary(title)}</b></summary>\n\n{text}\n\n</details>\n")

    for line in body.splitlines():
        if line.startswith("### "):
            flush()
            title, entry = line[4:].strip(), []
        elif title is None:
            out.append(line)
        else:
            entry.append(line)
    flush()
    return "\n".join(out).strip()


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: changelog-notes.py <version> [changelog]", file=sys.stderr)
        return 2
    version = sys.argv[1]
    path = sys.argv[2] if len(sys.argv) > 2 else "CHANGELOG.md"
    with open(path, encoding="utf-8") as f:
        body = section(f.read(), version)
    if not body:
        print(f"{path} has no notes for {version}: add a '## [{version.lstrip('v')}]' section "
              "with what changed (see RELEASING.md).", file=sys.stderr)
        return 1
    notes = fold(body)
    if len(notes) > MAX_CHARS:
        print(f"The notes for {version} in {path} are {len(notes):,} characters, more than the "
              f"{MAX_CHARS:,} a release takes (GitHub refuses a release body past 125,000): "
              "shorten the section to what the release is (see RELEASING.md).", file=sys.stderr)
        return 1
    print(notes)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
