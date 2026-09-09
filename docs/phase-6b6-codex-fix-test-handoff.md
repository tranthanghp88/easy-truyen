# Phase 6B.6 — bản sửa Codex và bàn giao kiểm thử AG

Ngày: 2026-09-08. **Chưa chạy test/lint/build theo yêu cầu người dùng. Không có kết quả PASS mới.**
Báo cáo AG 144 unit PASS là bằng chứng của phiên bản trước bản sửa này; không dùng để nghiệm thu bản sửa.

## File Codex sửa trong lượt này

- `src/services/syncTransaction.ts`: validate toàn bộ journal trước recovery writes; kiểm tra partition ownership, payload, stage, snapshots; giữ journal cũ; reject input trùng/không hợp lệ; rollback cả attempted writes; kiểm tra cleanup; boundary callback trong account write lock.
- `src/services/anonymousDataMigration.ts`: giữ intent ledger/source snapshots khi resume; kiểm tra UID/dataset/consent; khóa browser dùng chung giữa các tài khoản; auth guard sau await; không replay mutation đã mất mà chưa có bằng chứng ACK; archive raw nguyên vẹn; không xóa owned-local nguồn; kiểm tra nguồn trước cleanup; kiểm tra sức chứa cả batch; không suy ra completed từ queue rỗng.
- `src/services/anonymousDataMerge.ts`: explicit snapshot không đọc lặp legacy; local scope không nhập thêm legacy; history luôn chia phần trăm cho 100, không bịa chapter ID/chapter number/visitedAt; validate payload tất cả domain trước enqueue.
- `src/services/anonymousDataBackup.ts`: bảo vệ backup mới khỏi tự prune khi chưa có quy trình xác nhận dữ liệu đã an toàn.
- `src/services/syncOutbox.ts`: cung cấp remainingItems/remainingBytes cho kiểm tra batch.
- `src/services/syncUnresolved.ts`: read-back verification; retry cùng operation/payload giữ record ID; không thay record của operation khác.
- `src/context/AnonymousDataMigrationProvider.tsx`: guard auth generation A→B→A; UI không đóng như thành công khi manifest pending/recovery/needs-attention.
- `tests/unit/anonymous-data-migration.test.ts`: fixture exclusive lock tuần tự và case thiếu lock giữ nguyên dữ liệu.
- `tests/unit/sync-transaction.test.ts`: bổ sung intent ledger vào fixture prepared hợp lệ; regression journal giả không được xóa dữ liệu.

Các file AG đã sửa từ trước, ngoài danh sách trên, không được Codex sửa trong lượt này. Không sửa SQL/RPC, Reader, catalog, Publisher, lockfile hoặc Auth callback.

## Lệnh AG chạy

Chạy ở `C:\a05`, mỗi gate một lần; chỉ chạy lại phần thất bại sau khi có sửa tương ứng:

```powershell
npm run test:unit
npm run lint
npm run build
git diff --check
npm run test:e2e:regression
```

Chạy unit toàn bộ một lần đã bao gồm các suite migration/backup/merge/outbox/transaction. Không cần chạy lại từng suite nếu gate toàn bộ đã PASS. Cấu hình regression bao gồm anonymous-data-migration và các regression local, dùng server riêng; không nối vào server dev cũ.

## Các ca bắt buộc kiểm chứng / bổ sung regression nếu chưa có

1. Journal thiếu ledger, stage lạ, ownership trùng/ngoài tập, UID khác, payload khác, snapshot sai kiểu/key: FAIL operation trước mọi write; raw journal và dữ liệu cũ nguyên vẹn; recovery mode bật.
2. setItem thành công nhưng read-back lỗi tại mutation/archive: rollback cả key gây lỗi. Rollback/read-back/delete journal lỗi: giữ recovery, không báo completed.
3. Resume mất điện sau manifest preparing: giữ operation ID, consent, backup, toàn bộ intents/source snapshot. Intent ledger thiếu: bảo toàn raw và báo recovery; không tạo ID mới.
4. Hai tab/tài khoản tranh cùng guest: chỉ một executor trong khóa. Không có Web Locks: từ chối trước write. A→B→A trong lúc chờ lock/enqueue: callback cũ không cập nhật UI, không finalize nguồn.
5. Keep Local → Keep Local retry không xóa owned-local. Keep Local → Merge không ghi đè toàn bộ nguồn bằng subset local-only. Restore account A khi guest đang thuộc B không được đọc/ghi namespace B.
6. Explicit snapshot reading/bookmark/history chỉ tạo một action mỗi record, không kéo legacy ngoài snapshot. History 0, 0.5, 1, 50, 100 phải thành 0, 0.005, 0.01, 0.5, 1. Thiếu chapter ID giữ local; tuyệt đối không sinh ch-1.
7. Archive raw giữ nguyên settings dạng scalar, theme, voiceURI, JSON hỏng và record không tương thích. Backup chưa xác nhận an toàn không bị prune.
8. Unresolved retry cùng operation/payload giữ ID; operation khác không bị thay thế. Storage read-back lỗi phải báo recovery.
9. Queue blocked/invalid không được completed. Mutation từng enqueue nhưng đã mất không có ACK không được replay với ID mới hoặc suy ra thành công; giữ needs-attention và nguồn/backup.
10. Sức chứa thiếu cho cả batch: không ghi nửa batch; giữ pending. Các mutation đã tồn tại không bị tính thêm vào nhu cầu sức chứa.
11. UI pending/needs-attention không hiển thị hoàn tất, không đóng như thành công. Logout/login/account isolation và Chrome/Edge sync baseline không hồi quy.

PASS chỉ khi assertion kiểm tra storage/outbox/manifest thực, không chỉ dialog đóng. Test chỉ click Keep Local hiện có chưa đủ để chứng minh toàn bộ user flows.

## Giới hạn còn tồn tại — không được báo COMPLETE

Bản sửa này là bản vá bảo toàn dữ liệu, chưa hoàn thành toàn bộ migration pipeline:

- Executor còn đọc targetSnapshot từ account cache; chưa fetch/paginate snapshot cloud thật. Không được dùng cache rỗng làm bằng chứng cloud rỗng.
- Chưa có durable per-intent server outcome ledger. Vì vậy mutation biến mất mà thiếu ACK được giữ needs-attention, không tự completed/xóa nguồn.
- Chưa hoàn thiện auto-resume và chuyển scope để drain queue khi Keep Local → Merge, đặc biệt queue gần đầy. Pending không được coi là acceptance PASS.
- Catalog resolution và toàn bộ merge conflict policy vẫn cần integration coverage; không dùng unit count thay bằng chứng này.

Những mục này là tồn tại trong code, không phải các test online được phép hoãn. AG phải ghi FAIL/NOT IMPLEMENTED nếu gate end-to-end yêu cầu chúng; không đổi expectation thành PASS chỉ vì guard đã giữ được dữ liệu.

Email thật và môi trường hosted được chuyển sang đợt online đúng quyết định người dùng. Supabase Local/DB không tự động được miễn bởi quyết định này; nếu chưa có môi trường, ghi BLOCKED cùng lý do, không PASS. Không chạy reset DB có dữ liệu người dùng.
