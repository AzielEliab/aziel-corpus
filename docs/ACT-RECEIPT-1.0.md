# ACT-RECEIPT-1.0 — Public action receipts

Author: Aziel Eliab  
Origin: https://www.azielcorpuslibrary.net/receipts  
Spec id: ACT-RECEIPT-1.0  
Neighbors: INGEST-AS-RECEIPT-1.0, RE-EXPAND-FROM-ARCHIVE-1.0, MESH-COLD-COPY-1.0, MESH-SPLIT-WIRES-1.0, NO-LIE-NO-REWRITE-1.0  
Not a Softwares-tab product. Not GodLock. Not TemporalLock. Not local ChainLock.
Neighbors: NO-LIE-NO-REWRITE-1.0, CROSS-NETWORK-SURVIVAL-1.0, MESH-REEXPAND-1.0, MESH-REHEAL-1.0, INGEST-AS-RECEIPT-1.0
No rewrite key. A published receipt is not mutated in place.

## What already existed

Aziel Runtime already stamps internally:

- ChainLock CL-0.4 `interact` / `append` on local chains (`session`, `acts`, `learn`). Fail-closed verify. Not a public ledger.
- Provenance Input Packets (IP-1.0) before ChainLock-IN.
- Library D1 `ledger` + `document_ledger` for ingest/review/lattice on AZDOC records.
- Public `/receipt/AZDOC-*` JSON + HTML for **documents**.
- ForgeReceipts (local mint/verify) and TemporalLock (timeslate receipts).

Those are document or local-vault receipts. They do not publish every runtime/site **action** as a four-field public record.

## What this adds

A new library tab `/receipts` plus machine endpoints:

- `GET /receipts` — human tab
- `GET /receipts.jsonl` — crawl/index stream
- `GET /v1/receipts` — JSON + JSON-LD Dataset
- `GET /receipts/{hash|AZACT-…}`
- `GET /receipts/verify` — fail-closed chain check; paste `?hash=` for yes/no against the published lockset tip (INGEST-AS-RECEIPT-1.0)
- `GET /v1/receipts/verify` — machine yes/no + chain
- `GET /lockset.json` — lockset core + CROSS-NETWORK-SURVIVAL + NO-LIE / NO-REWRITE (SHA-256 of the core is the published tip)
- `POST /v1/receipts/append` — gated (`x-aziel-receipt` = `RECEIPT_APPEND_TOKEN`)

Each receipt stores exactly four public things:

1. hash (`entry_hash`, SHA-256 of canonical payload including `previous_hash`)
2. one sentence of the requested action
3. one sentence of the output given
4. event metadata: surface, path, method, status, tool, spec, runtime version — never user, email, IP, geo, location, cookies, tokens

Immutable: insert only. No update route. No delete route. Broken `prev` isolates.

## Scope of auto-mint

Not every HTML page view. Significant actions only:

- `POST /v1/*`, `POST /runtime/*`, `POST /event`
- `GET /v1/search`
- FragGate list/call and `POST /runtime/mcp`
- `GET /download`

Runtime nodes push the same four-field body to `/v1/receipts/append` after a local ChainLock stamp if the operator set the token.

## Note 2026-12-17

The published lines above stay as they were. This note records the wire schema and the crash-leftover copy. It does not replace those lines.

The published name `prev` is `previous_hash` on the wire.

Corpus and runtime hash one preimage. The wire schema is `act-receipt-wire/1`. Canonical bytes are UTF-8 JSON with sorted keys. SHA-256 of those bytes is `hash`.

```json
{"event":{"method":"POST","path":"/v1/fraggate/call","runtime_version":"2.0.0-rc1","spec":"ACT-RECEIPT-1.0","status":200,"surface":"fraggate","tool":"chainlock_append"},"output":"Returned 200 without breaking the engine path.","previous_hash":"0000000000000000000000000000000000000000000000000000000000000000","request":"FragGate called chainlock_append."}
```

SHA-256: `75691a01a3bc495723a8b88f71af506ed8a782239ca58e8d26174eee68f34563`

Hashed fields are `previous_hash`, `request`, `output`, and `event`. `event.status` is a JSON number. Optional attempt fields (`request_id`, `attempt_n`, `parent_receipt_id`, `correlation_id`, `outcome`) are hashed when present, including `parent_receipt_id: null`. `action`, when sent, must equal `request`. A display `metadata` object is not part of the preimage.

The append body carries `spec` (`ACT-RECEIPT-1.0`), `hash`, `previous_hash` (64 lowercase hex), `request`, `output`, and `event`. `schema` may be `act-receipt-wire/1`. A different spec or schema, an event field outside the list, or a hash that does not match the canonical bytes is refused and not stored. The response `hash` is the stored hash.

`GET /v1/receipts/tip` returns `{ "hash": "<tip>", "tip": "<tip>", "spec": "ACT-RECEIPT-1.0", "schema": "act-receipt-wire/1" }`. Empty chain: both values are 64 zeros and `ok` is true.

A KV append that stored an entry and stopped before the index named it leaves that entry listed and unindexed. When that entry continues the indexed tip in one line, and each stored body still hashes, import copies those bodies onto the receipt chain in that order. The copy does not change the KV entry, does not delete it, and does not rewrite the KV index. The next append links to the copied tip.

Two stored entries that continue the same hash stay `ACT-IMPORT` (HTTP 503). Copying one would drop the other. A continuation whose stored bytes do not hash stays `ACT-IMPORT` (HTTP 503). Making those bytes hash would rewrite them. A continuation is also left uncopied when the indexed prefix itself is incomplete. This store does not rewrite receipt bytes, so those cases have no repair.

## Mesh / crawlers

`robots.txt`, `llms.txt`, `ai.txt`, and `sitemap.xml` allow `/receipts` and `/lockset.json`. JSON-LD `@type: Dataset` is on the tab. Humans and crawlers stay uncapped on HTML/search/SEO. Ingest is a receipt (INGEST-AS-RECEIPT-1.0). Re-expand is from archive bytes, not crawler memory (RE-EXPAND-FROM-ARCHIVE-1.0). Die-with-pull / split-wires / cold-copy mesh refuse stay.

## Identity lock

Public identity is Aziel Eliab only. No legal name. No home or county. No custody-case copy on this surface.
