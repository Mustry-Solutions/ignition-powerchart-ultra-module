"""Decide whether this checkout has already passed CI. Unknown evidence means a full run."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

CHECKS = {"Build & test", "E2E (Playwright)", "E2E (Playwright, Ignition 8.3.3)"}


def api(path):
    repo = os.environ["GITHUB_REPOSITORY"]
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/actions/{path}"], timeout=20))


def passed(event, sha, module=None):
    # A PR run is indexed by the branch head, even though checkout tested a merge.
    # Require the tree and first parent recorded by the job that built that merge.
    query = f"workflows/ci.yml/runs?event={event}&head_sha={sha}"
    if event == "push":
        query += "&branch=main"
    runs = api(query)
    if runs["total_count"] != 1:
        return False
    run, = runs["workflow_runs"]
    if (run["head_repository"]["full_name"] != os.environ["GITHUB_REPOSITORY"]
            or run["head_sha"] != sha or run["event"] != event or run["conclusion"] != "success"
            or run["path"] != ".github/workflows/ci.yml"):
        return False
    result = api(f"runs/{run['id']}/jobs?filter=latest&per_page=100")
    jobs = result["jobs"]
    if result["total_count"] != len(jobs) or any(job["conclusion"] not in ("success", "skipped") for job in jobs):
        return False
    for name in CHECKS | ({module} if module else set()):
        if [job["conclusion"] for job in jobs if job["name"] == name] != ["success"]:
            return False
    print(f"Verified {event} CI {run['html_url']} for {sha}")
    return True


def git(*args):
    return subprocess.check_output(["git", *args]).decode()


def release_notes(base):
    # Only a new release section directly below Unreleased qualifies. Use the
    # publisher's own empty-section and folded-length checks, even on a full run.
    path = Path("CHANGELOG.md")
    if path.is_symlink() or not path.is_file():
        return False
    before = re.findall(r"^## .*", git("show", f"{base}:CHANGELOG.md"), re.M)
    after = re.findall(r"^## .*", path.read_text(encoding="utf-8"), re.M)
    if len(after) < 2 or after[0] != "## [Unreleased]" or after[:1] + after[2:] != before:
        return False
    match = re.fullmatch(r"## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}", after[1])
    if not match or any(h.startswith(f"## [{match[1]}]") for h in before):
        return False
    if subprocess.call([sys.executable, "ops/changelog-notes.py", match[1]], stdout=subprocess.DEVNULL):
        sys.exit("Invalid release notes")
    print(f"Validated release notes for {match[1]}")
    return True


def reuse(event, payload, tree, parents):
    if event == "pull_request":
        pr = payload["pull_request"]
        if pr["base"]["ref"] != "main" or parents != [pr["base"]["sha"], pr["head"]["sha"]]:
            return False
    elif event == "push":
        if payload["ref"] != "refs/heads/main" or payload["forced"] or parents[:1] != [payload["before"]]:
            return False
    else:
        return False

    base = parents[0]
    changes = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD")
    notes_only = changes == "CHANGELOG.md\0"
    if notes_only and not release_notes(base):
        return False
    if os.environ["GITHUB_RUN_ATTEMPT"] != "1":
        return False
    if notes_only:
        return passed("push", base)
    if event == "push" and len(parents) == 2:
        return passed("pull_request", parents[1], f"Assemble {tree} on {base}")
    return False


if __name__ == "__main__":
    tree, *parents = git("show", "-s", "--format=%T %P", "HEAD").split()
    mode = "full"
    try:
        payload = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        if reuse(os.environ["GITHUB_EVENT_NAME"], payload, tree, parents):
            mode = "reuse"
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f"Cannot establish prior CI success ({error}). Running all checks.")
    print(f"CI mode: {mode}")
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        print(f"mode={mode}", file=out)
        print(f"tree={tree}", file=out)
        print(f"base={parents[0] if parents else 'none'}", file=out)
