# Phase 7 targeted contract investigation

Baseline: `e46f05f`. No applicable AGENTS.md found in the workspace or its parent.

The accessible a01 exporter (`src/core/services/export-service.ts` and
`src/screens/export.tsx`) currently produces HTML/DOCX, with TXT/Markdown service
methods. It sorts chapters by `order`, resolves effective content, and does not
export a versioned machine-readable package containing stable IDs and checksums.
These display exports cannot safely reconstruct source identity. a01 is outside
this writable workspace; implementation here will include an exporter specification.

The existing a05 command is `{requestId, mode, bookId, expectedRevision?,
existingBookSlug?, book:{title,author,description,status,tags},
chapters:[{number,title,content:string[]}]}` sent as multipart `command` with an
optional binary `cover`. It lacks chapter IDs, source revision, and checksums.
The hosted RPC generates chapter IDs; its ledger does not bind payload identity.
The frontend retains pending requests only in a ref and treats returned conflicts
as success. Both command paths limit JSON to 5 MiB. There is no large-book session.

Existing cover behavior: upload precedes RPC; an RPC error attempts removal, but a
returned conflict leaves an orphan. Exact replay with a cover hits an existing
object before the RPC ledger. Superseded covers are never removed.

Required mapping: source book/chapter IDs and Unicode content are authoritative;
source order must be explicit and unique. Source timestamps/revision are provenance,
never a replacement for the hosted expectedRevision. Slug must be supplied and
collision-checked, never silently suffixed. Server timestamps describe hosted commits.
Omitted chapters are retained (upsert-only); identity changes at an existing order
must fail. Cover absence retains the previous cover (typographic on create).

Implementation direction: a versioned package with per-chapter SHA-256 and an
aggregate canonical JSON checksum; bounded deterministic transport chunks stored
in a private durable session before one final transactional publish. The immutable
session binds request ID to complete payload identity, including cover checksum,
mode and expected revision. Resume reuses the session and request ID. No chapter
becomes public before final commit. Browser persistence must be account-scoped and
must complete before the first mutation. Validation errors identify fields only.

User selected the title “Siêu Cấp Thần Tướng” after the handoff. The specific source
version is being clarified; no novel has been copied or uploaded.
