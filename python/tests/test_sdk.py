"""Run with python -B -m unittest discover -s python/tests."""

import json
import os
import subprocess
import sys
import unittest
from importlib import metadata
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID

PROJECT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(PROJECT / "src"), str(PROJECT)]
import check_install
from notex import Run, notify


def process(stdout=b"", *, error=b""):
    return subprocess.CompletedProcess([], int(bool(error)), stdout, error)


VERSION = process(b"notex-sdk 0.1.0\n")


class SdkTests(unittest.TestCase):
    def setUp(self):
        mock = patch("notex.subprocess.run")
        self.invoke = mock.start()
        self.addCleanup(mock.stop)
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("NOTEX_CLI", None)

    def test_calls_absolute_program_with_data_only_on_stdin(self):
        cli = str(PROJECT / "custom path" / "notex")
        os.environ["NOTEX_CLI"] = cli
        result = {"ok": True, "state": "queued", "runId": "train-042", "key": "prep"}
        self.invoke.side_effect = [VERSION, process(json.dumps(result).encode())]
        receipt = notify("전처리 완료", target="ABB4", kind="step", run="train-042",
                         key="prep", progress=(1, 3), detail="한글\n$HOME \"' ; \t👋")
        self.assertEqual(receipt, result)
        check, send = self.invoke.call_args_list
        self.assertEqual(check.args[0], [cli, "--version"])
        self.assertEqual(check.kwargs["input"], b"")
        self.assertEqual(send.args[0], [cli, "send", "--json"])
        self.assertIs(send.kwargs["shell"], False)
        self.assertEqual(json.loads(send.kwargs["input"]), {
            "title": "전처리 완료", "target": "ABB4", "run": "train-042", "kind": "step",
            "key": "prep", "progress": [1, 3], "detail": "한글\n$HOME \"' ; \t👋",
        })

    def test_default_launcher_single_event_and_generated_receipt(self):
        response = {"ok": True, "runId": "auto-1", "key": "auto-2", "state": "dry_run"}
        self.invoke.side_effect = [VERSION, process(json.dumps(response).encode())]
        self.assertEqual(notify("hello", target="빌드", dry_run=True), response)
        call = self.invoke.call_args
        self.assertEqual(call.args[0][0], str(Path.home() / ".local/bin/notex"))
        self.assertEqual(json.loads(call.kwargs["input"]), {
            "title": "hello", "target": "빌드", "kind": "info", "dryRun": True,
        })

    def test_identity_checked_before_any_data_is_sent(self):
        os.environ["NOTEX_CLI"] = "notex"
        with self.assertWarnsRegex(RuntimeWarning, "absolute_cli_path_required"):
            self.assertFalse(notify("private", target="ABC")["ok"])
        self.invoke.assert_not_called()
        os.environ.pop("NOTEX_CLI")
        self.invoke.return_value = process(b"NoTeX 0.0.3")
        with self.assertWarnsRegex(RuntimeWarning, "incompatible_cli"):
            self.assertFalse(notify("private", target="ABC")["ok"])
        self.assertEqual(self.invoke.call_count, 1)
        self.assertEqual(self.invoke.call_args.kwargs["input"], b"")

    @patch("notex._send")
    def test_run_generates_id_once_and_forwards_six_kinds(self, send):
        run = Run("ABB4", dry_run=True)
        self.assertIsInstance(UUID(run.id), UUID)
        self.assertNotEqual(run.id, Run("ABB4").id)
        send.assert_not_called()
        run.start("start")
        run.info("collect")
        run.warning("unstable")
        run.step("step")
        run.done("done")
        Run("ABB4", id="retry").failed("failed", progress=(2, 3), detail="no memory")
        events = [c.args[0] for c in send.call_args_list]
        self.assertEqual([e["kind"] for e in events],
                         ["start", "info", "warning", "step", "done", "failed"])
        self.assertTrue(all(e["run"] == run.id and e["dryRun"] for e in events[:-1]))
        self.assertTrue(all("key" not in e for e in events))
        self.assertEqual(events[-1], {
            "target": "ABB4", "run": "retry", "kind": "failed", "title": "failed",
            "progress": [2, 3], "detail": "no memory",
        })

    @patch("notex._send")
    def test_key_and_progress_are_independent(self, send):
        run = Run("ABB4", id="train-042")
        for key in (None, "prep"):
            for progress in (None, (1, 3)):
                with self.subTest(key=key, progress=progress):
                    run.step("완료", key=key, progress=progress)
                    event = send.call_args.args[0]
                    self.assertEqual("key" in event, key is not None)
                    self.assertEqual("progress" in event, progress is not None)
                    self.assertEqual(event["run"], "train-042")

    def test_bad_inputs_rejected_before_launch(self):
        for args in [
            {"title": " "}, {"title": "bad\nline"}, {"title": "x" * 101},
            {"title": "a\u2028b"}, {"detail": "\ud800"},
            {"target": "/target"}, {"run": ""}, {"kind": "oops"}, {"key": "finish"},
            {"kind": "start", "key": "k"}, {"kind": "done", "key": "k"},
            {"kind": "failed", "key": "k"}, {"progress": (1, 0)}, {"progress": (0, 4)},
            {"progress": (1, True)}, {"progress": 2}, {"progress": (1, 2**31)},
            {"progress": "1/3"}, {"detail": "x" * 801}, {"dry_run": "no"},
        ]:
            with self.subTest(args=args), self.assertRaises((ValueError, TypeError)):
                notify(**{"title": "ok", "target": "ABB4", **args})
        self.invoke.assert_not_called()

    def test_queue_failure_warns_without_interrupting_caller_or_exposing_logs(self):
        for action, code in [
            (FileNotFoundError(), "cli_unavailable"),
            (subprocess.TimeoutExpired([], 1), "cli_timeout"),
            (process(error=b"Node warning\nrun_closed\n"), "run_closed"),
            (process(error=b"private"), "send_failed"),
            (process(b"private"), "invalid_cli_response"),
            (process(b'{"ok":true}'), "invalid_cli_response"),
        ]:
            with self.subTest(code=code):
                self.invoke.side_effect = [VERSION, action]
                with self.assertWarnsRegex(RuntimeWarning, code) as warning:
                    receipt = Run("ABC", id="test").step("private", key="stage")
                self.assertNotIn("private", str(warning.warning))
                self.assertEqual(receipt, {
                    "ok": False, "error": code, "runId": "test", "key": "stage",
                })


class InstallTests(unittest.TestCase):
    @patch("check_install.metadata.distribution")
    @patch("check_install.util.find_spec")
    def test_existing_import_and_upgrade(self, find_spec, distribution):
        sdk_path = PROJECT / "src/notex/__init__.py"
        sdk = SimpleNamespace(files=["notex/__init__.py"], locate_file=lambda _: sdk_path)
        distribution.side_effect = [metadata.PackageNotFoundError(), sdk] * 2
        find_spec.return_value = SimpleNamespace(origin=str(sdk_path))
        check_install.check()
        find_spec.return_value = SimpleNamespace(origin=str(PROJECT / "other/notex.py"))
        with self.assertRaisesRegex(SystemExit, "Another package"):
            check_install.check()

    @patch("check_install.metadata.distribution")
    def test_unrelated_installed_distribution(self, distribution):
        distribution.return_value = SimpleNamespace(locate_file=lambda _: PROJECT)
        with self.assertRaisesRegex(SystemExit, "Another distribution"):
            check_install.check()


if __name__ == "__main__":
    unittest.main()
