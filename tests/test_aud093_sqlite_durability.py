import sqlite3
import tempfile
import unittest
from pathlib import Path

from aziel_library.core import AzielLibrary


class Aud093SqliteDurabilityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "vault"
        self.lib = AzielLibrary(self.root)
        src = Path(self.tmp.name) / "doc.txt"
        src.write_text("hello world corpus test document about history", encoding="utf-8")
        self.rid = self.lib.ingest([str(src)])[0]["record_id"]

    def tearDown(self):
        self.tmp.cleanup()

    def test_writable_connection_uses_wal_and_full_sync(self):
        with self.lib._connect() as c:
            self.assertEqual(c.execute("PRAGMA journal_mode").fetchone()[0].lower(), "wal")
            self.assertEqual(c.execute("PRAGMA synchronous").fetchone()[0], 2)
            self.assertEqual(c.execute("PRAGMA foreign_keys").fetchone()[0], 1)

    def test_readonly_mirror_opens_without_changing_journal_mode(self):
        ro = AzielLibrary(self.root, readonly=True)
        with ro._connect() as c:
            self.assertEqual(c.execute("SELECT COUNT(*) FROM records").fetchone()[0], 1)
        self.assertTrue(ro.fts_integrity_check()["ok"])

    def test_fts_integrity_and_rebuild_after_interrupted_index(self):
        self.assertTrue(self.lib.fts_integrity_check()["ok"])
        with self.lib._connect() as c:
            c.execute("DELETE FROM records_fts")
        check = self.lib.fts_integrity_check()
        self.assertFalse(check["ok"])
        self.assertEqual(check["missing"], 1)
        rebuilt = self.lib.rebuild_fts()
        self.assertEqual(rebuilt["indexed"], 1)
        self.assertTrue(self.lib.fts_integrity_check()["ok"])
        self.assertEqual([r["record_id"] for r in self.lib.search("history")], [self.rid])
        with self.lib._connect() as c:
            c.execute("INSERT INTO records_fts(record_id,title,body,subjects,entities) VALUES('AZDOC-ORPHAN','x','y','z','')")
        self.assertEqual(self.lib.fts_integrity_check()["orphan"], 1)
        self.lib.rebuild_fts()
        self.assertTrue(self.lib.fts_integrity_check()["ok"])

    def test_upsert_surfaces_real_fts_errors(self):
        with self.lib._connect() as c:
            c.execute("DROP TABLE records_fts")
        # Table missing while FTS is expected to be available is no longer swallowed silently.
        with self.assertRaises(sqlite3.OperationalError):
            self.lib._upsert_fts(self.rid)
        self.lib.rebuild_fts()
        self.assertTrue(self.lib.fts_integrity_check()["ok"])

    def test_rebuild_refused_on_readonly_mirror(self):
        ro = AzielLibrary(self.root, readonly=True)
        with self.assertRaises(PermissionError):
            ro.rebuild_fts()
