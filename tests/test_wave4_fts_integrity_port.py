"""Wave 4A: FTS integrity catches duplicate rows and stale text; launcher validates --port range."""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from aziel_library.core import AzielLibrary

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('aziel_launcher_wave4', ROOT / 'aziel_launcher.py')
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class Wave4FtsIntegrityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "vault"
        self.lib = AzielLibrary(self.root)
        self.rids = []
        for i in range(3):
            src = Path(self.tmp.name) / f"doc{i}.txt"
            src.write_text(
                f"On 12 March 1936 Franklin Roosevelt met Winston Churchill in London. "
                f"Document {i} mentions New York and Yale University.",
                encoding="utf-8",
            )
            self.rids.append(self.lib.ingest([str(src)])[0]["record_id"])

    def tearDown(self):
        self.tmp.cleanup()

    def test_fresh_and_rebuilt_index_pass(self):
        check = self.lib.fts_integrity_check()
        self.assertTrue(check["ok"], check)
        self.assertEqual(check["duplicates"], 0)
        self.assertEqual(check["stale"], 0)
        self.lib.rebuild_fts()
        self.assertTrue(self.lib.fts_integrity_check()["ok"])

    def test_duplicate_fts_rows_are_flagged(self):
        with self.lib._connect() as c:
            c.execute(
                "INSERT INTO records_fts(record_id,title,body,subjects,entities) "
                "SELECT record_id,title,body,subjects,entities FROM records_fts LIMIT 1"
            )
        check = self.lib.fts_integrity_check()
        self.assertFalse(check["ok"], check)
        self.assertEqual(check["duplicates"], 1)
        self.assertEqual(check["fts_rows"], 4)
        self.assertEqual(check["indexed"], 3)
        self.assertEqual(check["missing"], 0)
        self.assertEqual(check["orphan"], 0)
        self.lib.rebuild_fts()
        self.assertTrue(self.lib.fts_integrity_check()["ok"])

    def test_stale_fts_body_is_flagged(self):
        with self.lib._connect() as c:
            c.execute("UPDATE records_fts SET body='stale unrelated text' WHERE record_id=?", (self.rids[0],))
        check = self.lib.fts_integrity_check()
        self.assertFalse(check["ok"], check)
        self.assertEqual(check["stale"], 1)
        self.assertEqual(check["missing"], 0)
        self.assertEqual(check["orphan"], 0)

    def test_stale_fts_title_and_subjects_are_flagged(self):
        with self.lib._connect() as c:
            c.execute("UPDATE records_fts SET title='old-name.txt' WHERE record_id=?", (self.rids[1],))
            c.execute("UPDATE records_fts SET subjects='Old Subject' WHERE record_id=?", (self.rids[2],))
        check = self.lib.fts_integrity_check()
        self.assertFalse(check["ok"], check)
        self.assertEqual(check["stale"], 2)

    def test_base_table_change_without_reindex_is_flagged(self):
        with self.lib._connect() as c:
            c.execute("UPDATE records SET extracted_text='changed base text' WHERE record_id=?", (self.rids[0],))
        check = self.lib.fts_integrity_check()
        self.assertFalse(check["ok"], check)
        self.assertEqual(check["stale"], 1)

    def test_readonly_mirror_detects_duplicates_and_stale_text(self):
        with self.lib._connect() as c:
            c.execute(
                "INSERT INTO records_fts(record_id,title,body,subjects,entities) "
                "SELECT record_id,title,body,subjects,entities FROM records_fts LIMIT 1"
            )
            c.execute("UPDATE records_fts SET body='stale' WHERE record_id=?", (self.rids[2],))
        ro = AzielLibrary(self.root, readonly=True)
        check = ro.fts_integrity_check()
        self.assertEqual(check["integrity"], "skipped-readonly")
        self.assertFalse(check["ok"], check)
        self.assertEqual(check["duplicates"], 1)
        self.assertEqual(check["stale"], 1)


class Wave4LauncherPortTest(unittest.TestCase):
    def _run(self, *args):
        env = dict(os.environ)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        return subprocess.run(
            [sys.executable, str(ROOT / "aziel_launcher.py"), "--no-browser", "--skip-bootstrap",
             "--skip-gazetteer", "--vault", str(Path(tempfile.gettempdir()) / "wave4-port-vault"), *args],
            cwd=ROOT, env=env, capture_output=True, text=True, timeout=60,
        )

    def test_is_valid_port_bounds(self):
        for port in (0, 1, 8765, 65535):
            self.assertTrue(launcher.is_valid_port(port), port)
        for port in (-1, 65536, 70000, True, "80", None):
            self.assertFalse(launcher.is_valid_port(port), port)

    def test_out_of_range_ports_exit_nonzero_before_startup(self):
        for bad in ("-1", "70000", "65536"):
            proc = self._run("--port", bad)
            self.assertEqual(proc.returncode, 2, (bad, proc.stdout, proc.stderr))
            self.assertIn("port must be an integer from 0 to 65535", proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)
            self.assertNotIn("STARTUP", proc.stdout + proc.stderr)


if __name__ == "__main__":
    unittest.main()
