from __future__ import annotations
import hashlib, hmac, json, os, zipfile
from dataclasses import dataclass
from pathlib import Path

from typing import Any

AZM_MAGIC = "AZIEL_MODEL_PACKAGE_V1"
AZK_MAGIC = "AZIEL_KNOWLEDGE_KIT_V1"
VALID_MAGICS = frozenset({AZM_MAGIC, AZK_MAGIC})
MAX_PACKAGE_META_BYTES = 2 * 1024 * 1024
MAX_PACKAGE_PAYLOAD_BYTES = 64 * 1024 * 1024
MAX_PACKAGE_TOTAL_BYTES = 128 * 1024 * 1024


def _resolve_hmac_key(hmac_key: bytes | None) -> bytes | None:
    if hmac_key is not None:
        return hmac_key
    env_val = os.environ.get("AZIEL_PACKAGE_HMAC_KEY", "").strip()
    return env_val.encode("utf-8") if env_val else None


def _read_zip_bounded(z: zipfile.ZipFile, name: str, max_bytes: int) -> bytes:
    with z.open(name, "r") as fp:
        data = fp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"zip entry exceeds byte limit ({max_bytes}): {name}")
    return data


def canonical(obj: Any) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


@dataclass
class PackageVerification:
    ok: bool
    kind: str
    package_id: str
    errors: list[str]
    manifest: dict


class AzielPackage:
    """
    Stable ZIP container with canonical manifest and payload hashes.
    The format is intentionally tiny so future runtimes can reimplement it
    without depending on this Python package.
    """

    @staticmethod
    def build(
        path: str | Path,
        *,
        magic: str,
        package_id: str,
        package_type: str,
        version: str,
        payloads: dict[str, bytes],
        metadata: dict | None = None,
        hmac_key: bytes | None = None,
    ) -> Path:
        if magic not in VALID_MAGICS:
            raise ValueError(f"invalid package magic: {magic!r}")
        effective_key = _resolve_hmac_key(hmac_key)
        path = Path(path)
        payload_meta = {
            name: {"sha256": sha256_bytes(data), "bytes": len(data)}
            for name, data in sorted(payloads.items())
        }
        manifest = {
            "magic": magic,
            "format_version": 1,
            "package_id": package_id,
            "package_type": package_type,
            "version": version,
            "payloads": payload_meta,
            "metadata": metadata or {},
        }
        manifest_bytes = canonical(manifest)
        envelope = {
            "manifest_sha256": sha256_bytes(manifest_bytes),
            "hmac_sha256": hmac.new(effective_key, manifest_bytes, hashlib.sha256).hexdigest() if effective_key else None,
        }
        path.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
            z.writestr("integrity.json", json.dumps(envelope, indent=2))
            for name, data in sorted(payloads.items()):
                z.writestr("payload/" + name, data)
        return path

    @staticmethod
    def verify(
        path: str | Path,
        hmac_key: bytes | None = None,
        *,
        allow_unsigned: bool = False,
        max_payload_bytes: int = MAX_PACKAGE_PAYLOAD_BYTES,
        max_total_bytes: int = MAX_PACKAGE_TOTAL_BYTES,
    ) -> PackageVerification:
        errors: list[str] = []
        manifest: dict = {}
        kind = "UNKNOWN"
        package_id = ""
        effective_key = _resolve_hmac_key(hmac_key)
        try:
            with zipfile.ZipFile(path) as z:
                raw_names = z.namelist()
                if len(raw_names) != len(set(raw_names)):
                    errors.append("duplicate ZIP entries detected")
                manifest = json.loads(_read_zip_bounded(z, "manifest.json", MAX_PACKAGE_META_BYTES))
                env = json.loads(_read_zip_bounded(z, "integrity.json", MAX_PACKAGE_META_BYTES))
                if not isinstance(manifest, dict) or not isinstance(env, dict):
                    errors.append("manifest and integrity must be JSON objects")
                    return PackageVerification(False, kind, package_id, errors, {})
                kind = str(manifest.get("magic", "UNKNOWN"))
                package_id = str(manifest.get("package_id", ""))
                if kind not in VALID_MAGICS:
                    errors.append(f"invalid package magic: {kind}")
                mb = canonical(manifest)
                stored_manifest_sha = env.get("manifest_sha256")
                if not isinstance(stored_manifest_sha, str) or not hmac.compare_digest(sha256_bytes(mb), stored_manifest_sha):
                    errors.append("manifest hash mismatch")
                if effective_key:
                    expected_hmac = hmac.new(effective_key, mb, hashlib.sha256).hexdigest()
                    stored_hmac = env.get("hmac_sha256")
                    if not isinstance(stored_hmac, str) or not hmac.compare_digest(expected_hmac, stored_hmac):
                        errors.append("manifest HMAC mismatch")
                elif not allow_unsigned:
                    errors.append("unsigned package rejected: provide hmac_key or explicit allow_unsigned=True")
                payloads_map = manifest.get("payloads")
                if not isinstance(payloads_map, dict):
                    errors.append("manifest payloads must be an object")
                    payloads_map = {}
                expected_entries = {"manifest.json", "integrity.json"}
                total_payload_bytes = 0
                for name, meta in payloads_map.items():
                    if not isinstance(name, str) or not name or name.startswith("/") or ".." in Path(name).parts:
                        errors.append(f"unsafe payload name: {name!r}")
                        continue
                    entry_name = "payload/" + name
                    expected_entries.add(entry_name)
                    try:
                        data = _read_zip_bounded(z, entry_name, max_payload_bytes)
                    except KeyError:
                        errors.append(f"missing payload: {name}")
                        continue
                    except ValueError as ve:
                        errors.append(str(ve))
                        continue
                    total_payload_bytes += len(data)
                    if total_payload_bytes > max_total_bytes:
                        errors.append(f"package exceeds max total payload bytes ({max_total_bytes})")
                        break
                    stored_sha = meta.get("sha256") if isinstance(meta, dict) else None
                    if not isinstance(stored_sha, str) or not hmac.compare_digest(sha256_bytes(data), stored_sha):
                        errors.append(f"payload hash mismatch: {name}")
                    if not isinstance(meta, dict) or len(data) != meta.get("bytes"):
                        errors.append(f"payload size mismatch: {name}")
                actual_entries = set(raw_names)
                extra_entries = sorted(actual_entries - expected_entries)
                if extra_entries:
                    errors.append(f"unexpected unverified ZIP entries: {', '.join(extra_entries)}")
        except Exception as e:
            errors.append(f"package read error: {type(e).__name__}: {e}")

        return PackageVerification(not errors, kind, package_id, errors, manifest)

    @staticmethod
    def read_json_payload(
        path: str | Path,
        name: str,
        *,
        hmac_key: bytes | None = None,
        allow_unsigned: bool = False,
        max_payload_bytes: int = MAX_PACKAGE_PAYLOAD_BYTES,
    ) -> dict | list:
        v = AzielPackage.verify(
            path,
            hmac_key=hmac_key,
            allow_unsigned=allow_unsigned,
            max_payload_bytes=max_payload_bytes,
        )
        if not v.ok:
            raise ValueError("package verification failed: " + "; ".join(v.errors))
        with zipfile.ZipFile(path) as z:
            return json.loads(_read_zip_bounded(z, "payload/" + name, max_payload_bytes))


class ModelPackage:
    @staticmethod
    def build(
        path: str | Path,
        model_id: str,
        model_type: str,
        version: str,
        model_data: dict,
        metadata: dict | None = None,
        hmac_key: bytes | None = None,
    ) -> Path:
        return AzielPackage.build(
            path,
            magic=AZM_MAGIC,
            package_id=model_id,
            package_type=model_type,
            version=version,
            payloads={"model.json": canonical(model_data)},
            metadata=metadata,
            hmac_key=hmac_key,
        )


class KnowledgeKit:
    @staticmethod
    def build(
        path: str | Path,
        kit_id: str,
        kit_type: str,
        version: str,
        data: dict,
        metadata: dict | None = None,
        hmac_key: bytes | None = None,
    ) -> Path:
        return AzielPackage.build(
            path,
            magic=AZK_MAGIC,
            package_id=kit_id,
            package_type=kit_type,
            version=version,
            payloads={"kit.json": canonical(data)},
            metadata=metadata,
            hmac_key=hmac_key,
        )
