# a01 → a05 transfer v1

Status: implementation under verification; not a production completion report.

## Source and mapping

The a01 `ExportService` emits HTML/DOCX (and service-level TXT/Markdown), not a
lossless machine package. Its `EffectiveContentResolver.resolveForExport` is the
source of content precedence. The a05 script `scripts/export-a01-transfer.ts`
implements a read-only selected-book adapter; it never writes into a01.

The user explicitly selected the real a01 book `book_huy33wrr`, “Siêu Cấp Thần
Tướng”, then explicitly selected chapters 1–20 after inspection found 20 export-ready
chapters out of 1,218 source records. The local a05 samples remain excluded.

| Source | Transfer | Authority |
| --- | --- | --- |
| book.id | book.id and source.bookId | exact source ID |
| chapter.id | chapters[].id | exact source ID |
| chapter.order | chapters[].number | exact source order; never renumbered |
| chapter.title | chapters[].title | exact source title |
| resolved effective text | chapters[].content = [text] | byte-preserving Unicode string, including whitespace/newlines |
| book.version | source.revision as decimal string | source provenance, never hosted revision |
| export event | source.exportedAt | exporter UTC timestamp; not fabricated source modified time |
| admin selection | book.slug | explicit stable lowercase URL slug; collision fails |
| hosted manifest.revision | expectedRevision | fresh server value; 0 means create |
| no source cover transfer | typographic on create / retain on update | no inferred deletion or external image fetching |
| database clock | published created_at / updated_at | hosted commit time |

Processing status in a01 is not publication completion status. The adapter exports
`ongoing`, blank description and no tags; it does not infer these from private
profiles. No credentials, absolute source paths, profile, reading state or account
storage are included. The adapter refuses missing effective text instead of falling
back to original untranslated text. It writes a new output file exclusively.

## Wire contract

`supabase/functions/_shared/transfer.ts` is the single browser/Edge validator.
Package fields are exactly `schemaVersion`, `source`, `book`, `chapters`,
`manifestChecksum`. Unknown fields and versions fail. The version is `a01-a05/1`.
Each chapter contains exactly `id`, `number`, `title`, `content`, `checksum`.
Source contains `application: a01`, `bookId`, `revision`, `exportedAt`, `kind: real`.

Each package contains one contiguous, ascending range of positive source chapter
numbers. A create package (`expectedRevision: 0`) must start at chapter 1. An update
package may start at any positive source number, including a single chapter such as
2001–2001. Chapter numbers and IDs are never renumbered. Existing hosted chapters
omitted from an update package remain intact.

Canonical JSON recursively sorts object keys lexicographically and keeps array
order; scalar encoding is JavaScript JSON.stringify. Hashes are lowercase hex
SHA-256 over UTF-8 canonical JSON. A chapter hash covers its content array. The
manifest hash covers `{schemaVersion,source,book,chapters}` with each chapter
containing only `{id,number,title,checksum}`. Thus metadata, order and content are
all bound without resending bodies in the header. Do not Unicode-normalize text.

A logical attempt is `{requestId: UUID v4, expectedRevision, package}`. It is
persisted in account-scoped IndexedDB before sending. One Web Lock per admin
serializes tabs. Tokens are never persisted in this journal.

POST `novels/transfer`, authenticated with the admin's bearer token:

1. `{action: begin, requestId, expectedRevision, header}` where header contains
   the manifest fields plus manifestChecksum. Server recomputes the hash and binds
   the session to exact header, revision and authenticated owner.
2. `{action: chapter, requestId, chapter}` for each deterministic chapter number.
   Server hashes content again, checks the manifest descriptor, and accepts exact
   retries. A changed chunk fails even when the client lies about its checksum.
3. `{action: commit, requestId}` atomically updates book and all staged chapters,
   records result, and increments revision once. Stale revisions return a durable
   conflict result. No new request ID is created for transport uncertainty.
4. `{action: status, requestId}` or replay begin returns received chapter numbers
   and prior result. Staged content is not returned publicly.

Limits: package 128 MiB UTF-8 JSON, manifest 7 MiB, a chapter 1 MiB, 20,000 chapters;
actual streamed HTTP body at most 8 MiB. Each chapter is one deterministic transport
chunk. Database staging additionally bounds aggregate stored JSON to 128 MiB.
Oversized inputs are rejected explicitly, never truncated. A transaction timeout
leaves the session resumable with no partially published chapters. These are hard
limits, not a claim of measured maximum-volume production performance.

Updates are upsert-only. Omitted hosted chapters are retained. Existing chapter IDs
at a number cannot change. Destructive removal is not offered by this version.
The transfer route retains existing covers. The manual publisher still manages
cover uploads; its new cover ledger retires unreferenced paths under the same
request lock used by commit before removing objects. Failed cleanup remains durable
for retry on a later manual publish. No periodic cleanup job is installed.

## a01 integration plan

For a native a01 export button, add a machine-package option beside HTML/DOCX in
`src/screens/export.tsx`. Load full selected chapters with `loadFullChapters`, require
an explicit range, and use the same effective-content resolver. Preserve IDs and
orders; call the shared validator before writing. Integrate checksum semantics
above (do not copy a05 browser account state). Prompt for slug and publication
status without deriving a novel-completed claim from processing status.

Easy Truyện exposes file import as a separate action from its management list and
manual publishing form. The imported JSON is reviewed and sent through the same
authenticated `begin`, `chapter`, and `commit` sequence. A future direct a01 action
may validate the package in memory and call that sequence without writing a file.
It must use the admin user's bearer session and must never embed a service-role
credential.

The read-only a05 adapter remains available for contract diagnostics and offline
package verification. The original a01 repository remains unchanged until its
direct publishing UI is implemented.

## Rollback and backup

Use forward-only migration `20260911100000_transfer_sessions.sql`. Old public read
routes and published rows remain compatible with the previous frontend/Edge. Do
not undo the migration or delete novels to roll back an application deployment.
Rolling back Edge disables transfer/resume until redeployed; private sessions remain.

Before the first real hosted mutation, obtain a logical database backup using the
linked project's CLI (`supabase db dump --linked` for schema and
`supabase db dump --linked --data-only --use-copy` for data, into ignored output
files). Export bucket objects separately: database dumps contain storage metadata,
not file bytes. Verify the backup and record the actual inventory/results before
publishing. Restore into an isolated project first, apply the matching schema and
copy data, then restore objects with original names; do not test restores over the
live project. A backup has not been claimed merely by documenting this procedure.

## Metadata-only example

The following is an illustrative transfer header, not a publishable novel package.
The two checksum placeholders must be replaced by calculated SHA-256 values. No
chapter body or user data is included.

```json
{
  "schemaVersion": "a01-a05/1",
  "source": {
    "application": "a01",
    "bookId": "synthetic-book-id",
    "revision": "1",
    "exportedAt": "2026-09-11T00:00:00Z",
    "kind": "real"
  },
  "book": {
    "id": "synthetic-book-id",
    "slug": "synthetic-contract-example",
    "title": "Synthetic metadata example",
    "author": "Example",
    "description": "",
    "status": "ongoing",
    "tags": []
  },
  "chapters": [
    {
      "id": "synthetic-source-chapter-id",
      "number": 1,
      "title": "Example chapter metadata",
      "checksum": "<SHA-256 of canonical content array>"
    }
  ],
  "manifestChecksum": "<SHA-256 of canonical manifest without this field>"
}
```

The additive follow-up migration
`20260911101000_publisher_zero_revision_compat.sql` preserves the pre-existing
manual publisher contract: a stale expectedRevision of zero returns conflict.
