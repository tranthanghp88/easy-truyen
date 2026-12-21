# Phase 7 Implementation Handoff — a01 to a05 Durable Publishing

## Purpose

This document is the starting handoff for a new Codex task. The task must implement the next production phase for Easy Truyện without re-auditing the whole repository.

The final product goal is a private personal reading website in which real novels prepared in a01 can be published to a05, stored durably in hosted Supabase, and read from the deployed Easy Truyện website.

## Baseline

- Workspace: `C:\a05`
- Branch: `main`
- Required baseline commit: `e46f05f` — `feat(publisher): add durable hosted publishing`
- Production frontend: `https://easy-truyen.pages.dev`
- Supabase project ref: `cveyohngledwkwxnqwvp`
- Hosted catalog currently contains zero books by design.
- Hosted account `tran.thanghp88@gmail.com` is confirmed and has:
  - display name: `bigbangs`
  - app metadata role: `admin`
- Phase 6B.6 and Phase 6B.7 are complete and must remain intact.

Completed hosted publisher infrastructure at the baseline:

- `published_books`, `published_chapters`, and `publish_requests` tables.
- Public `novel-covers` storage bucket.
- Transactional `public.publish_novel(...)` RPC restricted to `service_role`.
- Supabase Edge Function `novels` supporting the public catalog/read endpoints and authenticated admin publishing.
- Chapter IDs are stored as text so stable source IDs do not need to be rewritten.
- Frontend supports hosted catalog and publisher URLs through Vite environment variables.

Verification already completed for the baseline:

- Unit tests: 171/171 PASS.
- Database pgTAP: 115/115 PASS.
- ESLint: PASS.
- Production build: PASS.
- Hosted catalog check: zero books.
- Hosted login, account name, admin permission, account page, and publisher navigation: manually verified PASS.

## Fixed product decisions

These decisions are already approved and must not be reopened during implementation:

1. Only real user-selected novels may be uploaded to hosted storage.
2. “Siêu cấp thần tướng” and “Chinh Phụ Ngâm” currently found in local data are samples. Do not upload, migrate, seed, or use them as production acceptance data.
3. Do not add paid TTS. Audio/TTS integration is deferred to a later phase.
4. Keep the existing browser/device Web Speech behavior unchanged in this phase.
5. The website is personal and currently has one admin user, but server-side authorization must still be enforced.
6. Do not weaken RLS, service-role checks, account isolation, migration safety, backup/restore, or Phase 6B synchronization contracts.
7. Do not fabricate or rewrite novel IDs, chapter IDs, reading positions, fingerprints, or source metadata merely to make an import pass.
8. Publishing must be durable and resumable. A browser reload, retry, or network interruption must not create duplicate novels or chapters.
9. Existing out-of-scope files and untracked directories must remain untouched.

## Out-of-scope paths that must remain unchanged

At the handoff point, these paths are unrelated or intentionally untracked. Do not add, delete, move, format, stage, or commit them unless a later explicit user instruction changes scope:

- `docker`
- `docs/phase-6b6-executor-proposed.patch`
- `supabase/snippets/`
- `test-data/`
- `tests/concurrency/`

Do not modify SQL/RPC, authentication callbacks, Reader behavior, catalog behavior, or Phase 6B code unless targeted investigation proves a Phase 7 contract cannot be met without a specific change. Any such expansion must be explained before editing.

## Phase 7 objective

Implement one cohesive publishing pipeline:

`a01 real source novel -> validated transfer/export contract -> a05 admin publisher -> hosted Supabase transaction -> public Easy Truyện catalog and reader`

The task is complete only when a real novel explicitly selected by the user can be published or updated without duplicates, survives reload and a second browser/device read, and can be recovered or retried after an interrupted operation.

## Required investigation boundary

Perform a targeted investigation only. Do not audit the whole project.

Read first:

- `AGENTS.md` files applicable to changed paths.
- Current roadmap and `docs/codex-handoff-current-state.md`.
- Existing Phase 6B.6/6B.7 verification reports only where they define contracts reused by publishing.
- `src/services/publisherClient.ts`.
- The publisher/admin UI component and its direct state/service dependencies.
- `supabase/functions/novels/index.ts`.
- `supabase/migrations/20260911000000_hosted_publisher.sql`.
- `supabase/migrations/20260911005000_published_chapter_ids_text.sql`.
- `supabase/tests/hosted_publisher.sql`.
- Existing local novel index/manifest/chapter schemas and the smallest set of readers/loaders required to establish the source contract.
- The a01 export format or integration entry point, if it is present or accessible.

Before editing, document:

- Exact current a01 export shape.
- Exact a05 publish command shape.
- Field mapping for book, chapter, cover, ordering, timestamps, source identity, and revision.
- Which values are authoritative and which may be derived.
- How request IDs and expected revisions provide idempotency.
- Maximum request/payload size and the strategy for large novels.
- Current behavior when a cover upload succeeds but the database transaction conflicts or fails.

If a01 is outside the writable workspace, finish the a05 receiver and create a precise a01 integration specification or patch plan. Do not silently copy files from another repository or expand filesystem scope.

## Internal implementation checkpoints

Treat this as one task with internal checkpoints. Do not split it into separate prompts.

### P1 — Freeze and validate the transfer contract

Define a versioned transfer contract shared by the exporter/importer boundary.

Required behavior:

- Reject unknown schema versions.
- Validate IDs, slug, title, chapter order, chapter uniqueness, content presence, revision, and request ID before any hosted write.
- Preserve stable source book and chapter IDs.
- Detect duplicate slugs and duplicate chapter order explicitly.
- Reject sample/test fixtures from automatic production upload; production content must be selected explicitly by the admin.
- Produce actionable validation errors that identify the invalid field/chapter without including chapter content in logs.
- Define bounded payload sizes. If one request cannot safely contain a full novel, use deterministic chunks with a durable session/manifest rather than truncation.

Likely files to inspect or create:

- Existing publisher contract/types file, or a narrowly scoped new module under `src/services/`.
- `src/services/publisherClient.ts`.
- Targeted unit tests under `tests/unit/`.
- A documented JSON example containing synthetic metadata only, never a real/sample novel body.

P1 PASS when malformed, duplicated, oversized, and unsupported inputs are rejected before network mutation, while a valid synthetic contract retains exact IDs and chapter order.

### P2 — Complete durable server-side publish/update semantics

Audit and harden the current RPC and Edge Function around the transfer contract.

Required invariants:

- Authentication is verified by Supabase Auth on every mutation.
- Authorization uses trusted `app_metadata.role = admin`; never trust client metadata or a request-provided role.
- The Edge Function alone uses the service role. No service-role secret may enter frontend code, Vite variables, logs, fixtures, or git.
- `requestId` is idempotent: replay returns the prior result and creates no duplicate rows or objects.
- `expectedRevision` prevents lost updates.
- Book metadata and chapter mutations commit transactionally, or expose a durable recoverable intermediate state for payloads that require chunking.
- A failed/conflicting request does not leave an orphaned newly uploaded cover.
- Replacing a cover cleans the superseded object only after the database commit succeeds and only when no current record references it.
- Deleting/omitting chapters follows one explicit policy. Never infer destructive chapter deletion from a partial payload.
- Public GET routes return only published data and never expose admin metadata, storage internals, tokens, or unpublished operations.

Primary files:

- `supabase/functions/novels/index.ts`
- A new forward-only migration only if database contract changes are necessary.
- `supabase/tests/hosted_publisher.sql`
- Edge Function tests if the repository has an established harness.

P2 PASS when create, exact replay, update, stale revision, unauthorized call, interrupted call, cover failure, and orphan cleanup all have deterministic outcomes.

### P3 — Build the a05 admin import/publish workflow

Connect the durable endpoint to the existing admin UI.

Required behavior:

- Admin explicitly selects a real source package/novel.
- Show validation summary before publishing: title, slug, chapter count, first/last chapter, cover state, source ID, and intended create/update action.
- Do not display internal service details or secrets.
- Require explicit confirmation only for destructive replacement/removal. Normal create/update can proceed from the authorized publish action.
- Generate one stable request ID per logical attempt and reuse it across retries.
- Send the current server revision for updates.
- Disable duplicate submission while a request is active.
- Preserve the pending operation locally across reload and offer Resume/Retry.
- Treat an uncertain network result as unknown until the client queries/replays the same request ID.
- Report conflict separately from validation, authentication, authorization, transport, and server errors.
- Refresh the catalog only after confirmed success.

Primary files to identify during investigation:

- Existing publisher page/component.
- `src/services/publisherClient.ts`.
- The smallest related CSS and routing files.
- Focused tests for the publisher state machine.

P3 PASS when a double click, reload during request, timeout after commit, and stale edit cannot duplicate or silently overwrite content.

### P4 — Define and connect the a01 side

Implement the smallest stable connection available from a01.

Preferred order:

1. Direct versioned export package produced by a01 and explicitly imported in a05.
2. A local bridge/command only if both repositories already define and secure that mechanism.
3. A precise exporter specification if a01 cannot be modified from this workspace.

Required behavior:

- Export only the user-selected novel.
- Include stable source IDs and exact chapter order.
- Preserve Unicode content losslessly.
- Include a content checksum per chapter and an aggregate manifest checksum.
- Never include credentials, local absolute paths, browser storage, account tokens, reading progress, bookmarks, or private sync state.
- Validate the package again in a05; never trust a locally produced file solely because it came from a01.
- Reject a changed payload that reuses a request ID associated with a different checksum.

P4 PASS when a synthetic package round-trips losslessly and tampering, missing chapters, reordered duplicates, and checksum mismatches are rejected.

### P5 — Production verification and deployment

Run each appropriate automated gate once after implementation stabilizes. Avoid repeating the full suite without a code change or a specific failure reason.

Minimum automated gates:

```powershell
npm run test:unit
npm run test:db
npm run lint
npm run build
git diff --check
```

Run existing publisher/auth/E2E suites that directly cover the changed flow. Add a real hosted smoke test only if it uses an explicitly selected real novel or synthetic metadata/content created for the test and cleans up after itself. Never upload the two excluded sample novels.

Production acceptance checklist:

- Non-admin publish request: FAIL with authorization error and no writes.
- Admin validation of invalid package: FAIL before hosted mutation.
- Admin first publish of a user-selected real novel: PASS.
- Immediate replay with identical request ID/payload: PASS with no duplicates.
- Replay with same request ID and different checksum: FAIL.
- Update with correct revision: PASS and revision increments exactly once.
- Update with stale revision: FAIL as conflict with existing hosted data intact.
- Reload/timeout after server commit: Resume/replay discovers success; PASS without duplicate.
- Cover upload failure or publish conflict: no orphaned new cover.
- Public catalog shows the published novel after refresh.
- Manifest and every expected chapter load from the stable production URL.
- Reader opens first, middle, and last chapter.
- A second browser/device sees the same published content.
- Sign out/in retains hosted content and admin-only controls remain protected.
- Existing account sync, account isolation, migration, backup/restore, and reader regression tests remain PASS.

Deployment order:

1. Apply forward-only database migration if required.
2. Deploy the `novels` Edge Function if changed.
3. Verify public read endpoints and authenticated publish endpoint.
4. Build frontend using hosted environment variables.
5. Deploy `dist` to the existing Cloudflare Pages project `easy-truyen`.
6. Verify `https://easy-truyen.pages.dev` rather than relying only on the per-deployment preview URL.
7. Commit only the allowlisted Phase 7 files after tests pass. Do not stage unrelated untracked paths.

## Data safety and rollback

- Use forward-only migrations. Do not rewrite or delete the already applied hosted migration history.
- Do not wipe localStorage, IndexedDB, Supabase tables, storage buckets, or auth users to make tests pass.
- Before the first real production publish, capture a database/storage backup or document the exact export/restore procedure available for the current Supabase plan.
- A rollback of frontend or Edge code must remain compatible with already committed database rows.
- Never roll back by deleting a user’s published novel unless the user explicitly authorizes deletion of that concrete novel.

## Required final report

The implementation task must finish with one report containing:

- Baseline and final commit IDs.
- Exact files created/modified and the reason for each.
- Contract and data invariants preserved.
- Database/Edge/frontend deployments performed, with stable URLs and migration names.
- Automated test commands and PASS/FAIL counts.
- Manual production acceptance results.
- Any deviation or remaining limitation.
- Confirmation that excluded sample novels and unrelated untracked files were untouched.

Do not declare Phase 7 complete if only the UI exists, only synthetic unit tests pass, or the real hosted create/update/retry path has not been verified.

## Prompt for the new Codex task

Use this exact prompt:

> Work in `C:\a05` from baseline commit `e46f05f`. Read `docs/phase-7-a01-a05-implementation-handoff.md` and the targeted roadmap/handoff files it names. Implement Phase 7 as one cohesive task with internal checkpoints: integrate a user-selected real novel from a01 into the durable a05 hosted publisher and Easy Truyện online. Do not upload the two excluded sample novels, do not add paid TTS, and do not touch unrelated untracked paths. Investigate only the relevant publisher/export contracts, preserve Phase 6B safety and account isolation, run the specified gates once after stabilization, commit the scoped changes, and deploy only after all gates pass. Ask the user only when a real content selection or a major architecture/data decision is required.
