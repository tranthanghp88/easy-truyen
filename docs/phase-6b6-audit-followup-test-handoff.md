# Codex audit sau bản AG P0–P5 — bàn giao kiểm thử

Baseline code d989c04, plan e6027a5. Codex chưa chạy test/lint/build, chưa commit/push bản sửa trong lượt audit này.

## Kết luận

**Chưa chấp nhận COMPLETE.** Nội dung user dán là báo cáo A–E/136 unit/baseline 8db4aaf cũ. Working tree thực tế có hai module snapshot/receipts mới và báo cáo repo P0–P5/151 unit. Đã audit code đang có trên máy; mọi số PASS AG báo trước lượt sửa này không xác nhận working tree sau sửa.

## Các lỗi đã sửa trực tiếp

| Finding | Thay đổi đã ghi | File |
|---|---|---|
| F1: UI không truyền transport, executor có thể bỏ qua cloud preflight | Truyền Supabase/DEV test transport đúng guard ở execute/auto-resume. Merge không có transport bị chặn trước backup/manifest writes; snapshot kiểm tra payload, dates, cursor, revision, history thay vì coi malformed history là empty | src/context/AnonymousDataMigrationProvider.tsx; src/services/anonymousDataMigration.ts; src/services/anonymousDataSnapshot.ts |
| F2: Resume enqueue lại mutation đã ACK hoặc đã được conflict replacement xử lý | Skip intent đã queued/accepted/replaced/conflict/discarded; giữ IDs; theo replacement chain, Keep Cloud explicit terminal, discard không success. Cắt chunk theo cả bytes và remaining slots | src/services/anonymousDataMigration.ts; src/services/anonymousDataReceipts.ts |
| F3: Receipt/ledger dưới key A có thể chứa UID/ID B; register overwrite ledger | Strict key↔UID/ID check; validate domain/status/revision/timestamps/unique IDs; không overwrite ledger operation/checksum/backup/ID-list khác; validate receipt bindings trước registration writes | src/services/anonymousDataReceipts.ts |
| F4: ACK xóa outbox trước receipt | Ghi verified receipt sau validated local apply và trước delete; existing rollback snapshots vẫn phục hồi receipt/outbox/local apply | src/services/syncOutbox.ts |
| F5: Sau chuyển account scope, resume tìm guest dataset thay vì nguồn cũ | Persist/validate sourceScope + sourceSnapshots; scan manifest theo UID/key, không lấy duy nhất current guest ID; cho retry preflight chưa tạo ledger và chưa enqueue khi có source proof | src/services/anonymousDataMigration.ts |
| F6: Auto-resume gọi chồng/lặp do chính notifications | Coalesce inflight/trailing resume; lọc event UID, abort khi effect cleanup; không phát outbox notification ở nhánh pending không tiến triển | src/context/AnonymousDataMigrationProvider.tsx; src/services/anonymousDataMigration.ts |
| F7: Restore recovery xóa mọi key theo prefix kể cả data đã đổi và lặp cleanup ở failed | Validate backup/planned-key allowlist và mọi expected value trước delete; preserve changed target/raw journal; terminal rolled-back không cleanup lại edits mới | src/services/anonymousDataBackup.ts |
| F8: Guest ID mới nhưng canonical provenance vẫn cũ; local A finalize ghi đè guest B | Rotate provenance cùng dataset-id với read-back; finalize owned-local không sửa unrelated guest provenance | src/services/anonymousDataMigration.ts |

Tests được thêm/cập nhật, CHƯA CHẠY:

- `tests/unit/anonymous-data-migration.test.ts`: explicit complete-empty cloud transport cho test cần Merge; receipt sai UID giữ raw; replacement chờ ACK/discard không accepted; malformed history phải reject.
- `tests/unit/anonymous-data-backup.test.ts`: fixture restore có backup thật và planned keys hợp lệ; cleanup chỉ expected values, rolled-back không xóa edits về sau; target đã đổi phải giữ nguyên và báo lỗi.

Docs sửa: `docs/phase-6b6-verification-report.md`, `docs/codex-handoff-current-state.md`, file bàn giao này. Các file AG khác giữ nguyên. Không thay nội dung truyện/index/Publisher/SQL/Auth callback.

## Lệnh AG chạy

Có Supabase Local và môi trường test riêng: chạy một lần tại C:/a05:

```powershell
npm run test:phase6b5e
```

Runner gồm unit, DB/RLS, real concurrency/sync, regression, publisher, lint/build/diff và bundle scan. Không chạy lại từng gate sau khi runner đã PASS. Không reset DB hoặc copy fixture vào thư viện cá nhân. Nếu thiếu môi trường DB, ghi G4 BLOCKED và chạy các phần độc lập cần thiết:

```powershell
npm run test:unit
npm run lint
npm run build
git diff --check
npm run test:e2e:regression
```

Trên code mới không dùng số test lịch sử làm expected count. Nếu test fixture cũ chỉ xóa queue để giả ACK, phải đổi sang server/receipt outcome đúng contract; không nới guard để khôi phục số PASS.

## Các ca cần test bổ sung ở đường thực

1. UI Merge dùng transport thật; cache empty/cloud có data, page2 fail, history malformed và auth change cuối request không enqueue từ partial snapshot.
2. Merge → ACK → reload: outbox không tạo lại intent gốc; Keep Cloud kết thúc đúng, Use Device đợi replacement ACK; discard báo attention.
3. Keep Local → Merge chuyển user scope → reload: vẫn lấy source frozen/ID cũ, không lấy guest mới; lỗi preflight lần đầu rồi online retry không stuck do thiếu intents chưa từng tạo.
4. UID B event không resume A; burst events khi executor đang chạy chỉ có một active call; pending không tự tạo event loop.
5. Capacity 3 slots, >50 items, byte cap: không half-write; giữ cap hiện có. ACK/queue có chỗ phải wake đúng.
6. Receipt key mismatches, ledger operation/checksum/ID-list thay đổi, replacement cycle/cross-owner: dừng trước data writes, raw còn.
7. Fail từng read-back và kill quanh apply/receipt/delete; verify rollback/recovery thật. Thứ tự ACK mới không thay thế full crash test.
8. Restore startup với valid backup, journal giả, unknown key, changed target: chỉ valid expected keys được dọn; changed data giữ nguyên; rolled-back không đụng writes sau đó.
9. Keep Local/Use Cloud rotate guest: new dataset-id khớp provenance; A logout/login vẫn giữ owned-local, B không nhập A; local A finalize không đổi guest B.
10. Chrome/Edge baseline và truyện cá nhân còn đọc được; Đăng truyện/admin gate và index không thay sau suite.

## Khoảng trống còn mở — không ghi PASS thay cho việc chưa làm

Đây là bản vá theo findings có mục tiêu, chưa chứng nhận toàn bộ P0–P5:

- Migration handoff journal vẫn chưa có recovery đầy đủ cho crash giữa claim/copy/scope switch/clear/rotation. Code còn chuyển account scope trước khi archive commit; guest claim khi Merge pending cần kiểm chứng isolation. Legacy+anonymous cùng tồn tại chưa được executor xử lý đủ hai nguồn.
- `syncUnresolved.processResolvedRecord` còn dùng datasetId placeholder `unresolved`, receipt chưa được đưa vào ledger của operation gốc. Enqueue và removal unresolved chưa atomic; completion có thể bỏ sót generated intents. Không coi unresolved queue biến mất là synced.
- `syncTransaction.markReceiptSubmitted` chưa tích hợp đầy đủ receipt snapshots vào rollback/startup recovery của batch. ACK/conflict dùng in-memory rollback chưa phải durable journal cho tất cả điểm crash. Cần fault-injection trước khi chốt dữ liệu an toàn.
- Receipt hiện kiểm tra UID/operation/domain/entity nhưng chưa lưu đầy đủ immutable payload identity/server outcome type như plan yêu cầu. sourceChecksum trong manifest có nhánh vẫn là backupReference; chưa phải checksum nguồn verified.
- Chưa có evidence mới cho các E2E migration/pagination/cloud-present/receipt crash ở executor thật; real sync suite cũ không tự chứng minh toàn bộ migration.

Guard tổng outbox over-capacity được giữ nguyên. Đề xuất bỏ guard tổng (để reconcile receipt dù account có queue khác đầy) đã bị automatic approval review từ chối vì xem đó là thay đổi bảo vệ tài nguyên. Không né guard; riêng trường hợp này vẫn có thể giữ operation pending tới khi queue có chỗ. Các giới hạn queue trong syncOutbox không bị thay đổi.

Các mục mở nêu trên là phần chưa hoàn thiện, không phải email/hosted được hoãn. AG phải báo FAIL/NOT IMPLEMENTED hoặc BLOCKED đúng nguyên nhân; không dùng unit count/bundle PASS để ghi COMPLETE. Email thật và hosted vẫn ở đợt online theo quyết định đã có.
