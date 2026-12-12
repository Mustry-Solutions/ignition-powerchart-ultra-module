"""Regression cases for CI reuse. No GitHub access needed."""
import os
import unittest
from unittest.mock import patch

import ci_plan as ci


@patch.dict(os.environ, GITHUB_RUN_ATTEMPT="1", GITHUB_REPOSITORY="owner/repo")
class ReuseTest(unittest.TestCase):
    pr = {"pull_request": {"base": {"ref": "main", "sha": "base"}, "head": {"sha": "head"}}}
    push = {"ref": "refs/heads/main", "before": "base", "forced": False}
    parents = ["base", "head"]

    @patch.object(ci, "passed", return_value=True)
    @patch.object(ci, "release_notes", return_value=True)
    @patch.object(ci, "git", return_value="CHANGELOG.md\0")
    def test_release(self, git, notes, passed):
        for event, payload in [("pull_request", self.pr), ("push", self.push)]:
            self.assertTrue(ci.reuse(event, payload, "tree", self.parents))
            passed.assert_called_with("push", "base")
            self.assertFalse(ci.reuse(event, payload, "tree", ["other", "head"]))
        notes.return_value = False
        self.assertFalse(ci.reuse("pull_request", self.pr, "tree", self.parents))
        notes.return_value = True
        passed.return_value = False
        self.assertFalse(ci.reuse("push", self.push, "tree", self.parents))

    @patch.object(ci, "passed")
    @patch.object(ci, "git")
    def test_full(self, git, passed):
        for diff in ("", "CHANGELOG.md\0test.ts\0", " CHANGELOG.md\0", "old\0CHANGELOG.md\0"):
            git.return_value = diff
            self.assertFalse(ci.reuse("pull_request", self.pr, "tree", self.parents))
        self.assertFalse(ci.reuse("workflow_dispatch", {}, "tree", self.parents))
        self.assertFalse(ci.reuse("push", self.push, "tree", ["base"]))
        self.assertFalse(ci.reuse("push", dict(self.push, forced=True), "tree", self.parents))
        with patch.dict(os.environ, GITHUB_RUN_ATTEMPT="2"):
            self.assertFalse(ci.reuse("push", self.push, "tree", self.parents))
        passed.assert_not_called()

    @patch.object(ci, "git", return_value="code\0")
    def test_merge(self, git):
        run = dict(id=1, html_url="example", head_repository={"full_name": "owner/repo"},
                   path=".github/workflows/ci.yml", head_sha="head", event="pull_request", conclusion="success")
        jobs = [dict(name=name, conclusion="success") for name in sorted(ci.CHECKS | {"Assemble tree on base"})]

        def eligible(tree="tree"):
            runs = dict(total_count=1, workflow_runs=[run])
            with patch.object(ci, "api", side_effect=[runs, dict(total_count=len(jobs), jobs=jobs)]):
                return ci.reuse("push", self.push, tree, self.parents)

        self.assertTrue(eligible())
        self.assertFalse(eligible("different"))
        jobs[0]["name"] = "Assemble tree on other"
        self.assertFalse(eligible())
        jobs[0]["name"] = "Assemble tree on base"
        for state in ("failure", "cancelled", "skipped", None):
            run["conclusion"] = state
            self.assertFalse(eligible())
            run["conclusion"] = "success"
            jobs[-1]["conclusion"] = state
            self.assertFalse(eligible())
            jobs[-1]["conclusion"] = "success"
        jobs.pop()
        self.assertFalse(eligible())


if __name__ == "__main__":
    unittest.main()
