"""Regression tests for AUD-078 (archive/decompression safety) and AUD-079 (package HMAC & integrity)."""
from __future__ import annotations

import io
import json
import os
import stat
import tarfile
import zipfile
import zlib
from pathlib import Path

import pytest

from aziel_library.engines import TextExtractor
from aziel_library.external import _safe_extract_tar, _safe_extract_zip
from aziel_library.formats import AZK_MAGIC, AZM_MAGIC, AzielPackage, KnowledgeKit


def test_aud078_safe_extract_zip_rejects_traversal_symlink_and_size_bomb(tmp_path):
    # 1. Path traversal
    trav_zip = tmp_path / "trav.zip"
    with zipfile.ZipFile(trav_zip, "w") as z:
        z.writestr("../escape.txt", "evil")
    with pytest.raises(ValueError, match="unsafe zip member"):
        _safe_extract_zip(trav_zip, tmp_path / "out1")

    # 2. Symlink
    sym_zip = tmp_path / "sym.zip"
    with zipfile.ZipFile(sym_zip, "w") as z:
        zi = zipfile.ZipInfo("link")
        zi.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(zi, "/etc/passwd")
    with pytest.raises(ValueError, match="symlink"):
        _safe_extract_zip(sym_zip, tmp_path / "out2")

    # 3. Uncompressed byte cap
    bomb_zip = tmp_path / "bomb.zip"
    with zipfile.ZipFile(bomb_zip, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("big.bin", b"A" * 100_000)
    with pytest.raises(ValueError, match="max uncompressed bytes"):
        _safe_extract_zip(bomb_zip, tmp_path / "out3", max_total_bytes=4096)


def test_aud078_safe_extract_tar_rejects_traversal_symlink_and_size_bomb(tmp_path):
    # 1. Path traversal
    trav_tar = tmp_path / "trav.tar"
    with tarfile.open(trav_tar, "w") as t:
        info = tarfile.TarInfo("../escape.txt")
        data = b"evil"
        info.size = len(data)
        t.addfile(info, io.BytesIO(data))
    with pytest.raises(ValueError, match="unsafe tar member"):
        _safe_extract_tar(trav_tar, tmp_path / "out1")

    # 2. Symlink
    sym_tar = tmp_path / "sym.tar"
    with tarfile.open(sym_tar, "w") as t:
        info = tarfile.TarInfo("link")
        info.type = tarfile.SYMTYPE
        info.linkname = "/etc/passwd"
        t.addfile(info)
    with pytest.raises(ValueError, match="link/special"):
        _safe_extract_tar(sym_tar, tmp_path / "out2")

    # 3. Uncompressed byte cap
    bomb_tar = tmp_path / "bomb.tar.gz"
    with tarfile.open(bomb_tar, "w:gz") as t:
        info = tarfile.TarInfo("big.bin")
        data = b"B" * 100_000
        info.size = len(data)
        t.addfile(info, io.BytesIO(data))
    with pytest.raises(ValueError, match="max uncompressed bytes"):
        _safe_extract_tar(bomb_tar, tmp_path / "out3", max_total_bytes=4096)


def test_aud078_engines_cap_zip_office_and_pdf_zlib_streams(tmp_path, monkeypatch):
    ext = TextExtractor()
    monkeypatch.setattr(TextExtractor, "MAX_ZIP_MEMBER_BYTES", 1024)
    monkeypatch.setattr(TextExtractor, "MAX_ZIP_TOTAL_BYTES", 1024)
    doc = tmp_path / "oversized.docx"
    with zipfile.ZipFile(doc, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("word/document.xml", "<w:t>" + ("X" * 5000) + "</w:t>")
    text, status, meta = ext._zip_office(doc, ".docx")
    assert status == "EXTRACTED_ZIP_OFFICE"
    assert meta["size_capped"] is True
    assert text == ""

    monkeypatch.setattr(TextExtractor, "MAX_ZLIB_DECOMPRESS_BYTES", 256)
    huge_stream = zlib.compress(b"(BOMB_TEXT) Tj " * 200)
    pdf = tmp_path / "bomb.pdf"
    pdf.write_bytes(b"%PDF-1.4\nstream\n" + huge_stream + b"\nendstream\n")
    out = ext._pdf_basic(pdf)
    assert "BOMB_TEXT" not in out


def test_aud079_package_requires_hmac_by_default_and_checks_magic_and_extra_entries(tmp_path, monkeypatch):
    monkeypatch.delenv("AZIEL_PACKAGE_HMAC_KEY", raising=False)
    key = b"super-secret-signing-key"
    unsigned_pkg = KnowledgeKit.build(tmp_path / "unsigned.azk", "kit.u", "ENTITY_GAZETTEER", "1.0.0", {"entities": []})

    # Unsigned rejected by default
    v_default = AzielPackage.verify(unsigned_pkg)
    assert v_default.ok is False
    assert any("unsigned package rejected" in e for e in v_default.errors)

    # read_json_payload also fails closed on unverified unsigned package
    with pytest.raises(ValueError, match="package verification failed"):
        AzielPackage.read_json_payload(unsigned_pkg, "kit.json")

    # Explicit opt-in works for local unsigned packages
    assert AzielPackage.verify(unsigned_pkg, allow_unsigned=True).ok is True
    assert AzielPackage.read_json_payload(unsigned_pkg, "kit.json", allow_unsigned=True) == {"entities": []}

    # Signed package succeeds with right key, fails with wrong key
    signed_pkg = KnowledgeKit.build(
        tmp_path / "signed.azk", "kit.s", "ENTITY_GAZETTEER", "1.0.0", {"entities": [{"name": "Test"}]}, hmac_key=key
    )
    assert AzielPackage.verify(signed_pkg, hmac_key=key).ok is True
    assert AzielPackage.verify(signed_pkg, hmac_key=b"wrong-key").ok is False

    # Extra unverified ZIP entry rejected
    extra_pkg = tmp_path / "extra.azk"
    extra_pkg.write_bytes(signed_pkg.read_bytes())
    with zipfile.ZipFile(extra_pkg, "a") as z:
        z.writestr("sneaky.txt", "poison")
    v_extra = AzielPackage.verify(extra_pkg, hmac_key=key)
    assert v_extra.ok is False
    assert any("unexpected unverified ZIP entries" in e for e in v_extra.errors)

    # Invalid magic rejected
    bad_magic = tmp_path / "badmagic.azk"
    with zipfile.ZipFile(signed_pkg, "r") as zin, zipfile.ZipFile(bad_magic, "w") as zout:
        manifest = json.loads(zin.read("manifest.json"))
        manifest["magic"] = "EVIL_MAGIC"
        zout.writestr("manifest.json", json.dumps(manifest))
        zout.writestr("integrity.json", zin.read("integrity.json"))
        zout.writestr("payload/kit.json", zin.read("payload/kit.json"))
    v_magic = AzielPackage.verify(bad_magic, hmac_key=key)
    assert v_magic.ok is False
    assert any("invalid package magic" in e for e in v_magic.errors)
