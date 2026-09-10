# Bàn giao AG: kiểm thử bản sửa lease / abort sau audit 2026-09-09

## Trạng thái và phạm vi

Codex đã đọc báo cáo AG trong attachment `0feadb47-682c-43c1-b453-b68794bf260c/pasted-text.txt` và đối chiếu hai file AG sửa thêm: `syncEngine.ts`, `syncLease.ts`, cùng contract outbox và provider liên quan. Không audit lại toàn project.

AG báo runner 11 gate PASS trên bản trước lượt sửa này: 155 unit, 99 pgTAP, real DB concurrency, real sync, 46 regression và các gate còn lại. Đây là kết quả do AG cung cấp, không phải Codex chạy lại. Các gate đó không chứng minh toàn bộ tình huống migration chưa có test.

**Cập nhật nghiệm thu L1–L3 (2026-09-09): CHẤP NHẬN bản vá lease/abort trong phạm vi bàn giao. Phase 6B.6: CHƯA HOÀN TẤT.** AG báo 6 lệnh đã PASS: 163/163 unit (gồm 8 test mới), real sync 47.6s, 7/7 sync regression 19.6s, lint/build/diff-check. Codex đã đối chiếu source và tests với bản vá bàn giao, không phát hiện thay đổi code mới cần sửa trong lượt này. Đây là kết quả thực thi do AG cung cấp; Codex không chạy lại test và không commit/push.

Lượt chốt này chỉ chỉnh tài liệu về trạng thái nghiệm thu, nguồn kết quả và D1–D3; không cần yêu cầu AG chạy lại 6 lệnh. Các lệnh/acceptance bên dưới được giữ làm hồ sơ của lượt bàn giao đã hoàn thành.

Giới hạn bằng chứng: real E2E xác nhận hard navigation và hội tụ hai context, nhưng test không chủ động giữ request ở trạng thái in-flight ngay trước navigation. Các ca recovery/abort được cưỡng bức có kiểm soát trong unit tests. Không dùng real E2E này làm bằng chứng crash-in-flight cho toàn bộ migration executor.

## Các lỗi đã sửa

| Mục | Lỗi cụ thể | Sửa và invariant |
|---|---|---|
| L1 | `runLoop` bỏ qua exception của `recoverInterrupted` sau acquire. Có thể tiếp tục gửi các mutation khác và giữ lease dù mutation cũ chưa phục hồi được. | Dừng engine, release đúng token và báo error/disabled; không list/send khi recovery thất bại. Không xóa queue để vượt lỗi. |
| L2 | Sau await acquire/recovery, engine có thể đã bị cleanup nhưng vòng cũ vẫn tiếp tục. | Kiểm tra active/generation sau await; kiểm tra lại lease trước khi đọc queue. Vòng đã dừng không đọc/gửi tiếp hoặc ghi status mới. |
| L3 | Hai nhánh active abort trả mutation về pending nhưng tự kết thúc, phụ thuộc event bên ngoài mới chạy lại; nếu không có event thì queue đứng. | Abort khi engine còn active dùng nhánh retry/backoff hiện có, lưu `nextRetryAt` và tự lên lịch. Abort do shutdown/account/lease invalidation vẫn đi nhánh bảo toàn intent và không khởi động lại engine cũ. |

Bản sửa AG phục hồi orphan sau acquire được giữ lại. `syncLease.release()` đã so sánh owner + token trước khi xóa lease; giữ nguyên code `pagehide`/`beforeunload`, bổ sung test cho nó.

## File thay đổi trong lượt vá code trước khi AG kiểm thử

1. `src/services/syncEngine.ts`: `runLoop`, `processMutation` — sửa L1–L3.
2. `tests/unit/sync-engine.test.ts`: thêm 6 test dùng scheduler chủ động, không phụ thuộc sleep theo thời gian thực.
3. `tests/unit/sync-lease.test.ts`: thêm 2 test navigation; mở rộng test hết hạn để xác nhận owner cũ không xóa lease mới và dọn timer của owner cũ.
4. `docs/phase-6b6-verification-report.md`: ghi rõ kết quả AG là trước bản vá mới; chưa xác nhận COMPLETE.
5. `docs/codex-handoff-current-state.md`: cập nhật đầu tài liệu về bản vá mới chưa test.
6. `docs/phase-6b6-lease-abort-audit-handoff.md`: file bàn giao này.

Các thay đổi đã tồn tại trước lượt này giữ nguyên.

## Lệnh kiểm thử đã được AG báo PASS — lưu để đối chiếu

Chạy mỗi lệnh một lần với môi trường Supabase Local và fixture test riêng đang có. Không reset DB, không thay catalog/index của thư viện cá nhân. Không cần chạy lại toàn bộ pgTAP/Publisher vì bản vá này không sửa các phần đó.

```powershell
npm run test:unit
npm run test:e2e:sync:real
npx --no-install playwright test --config playwright.phase6b5e.config.ts tests/e2e/sync-client-concurrency.spec.ts tests/e2e/sync-infrastructure.spec.ts
npm run lint
npm run build
git diff --check
```

Nếu lỗi, chỉ chạy lại ca/gate bị ảnh hưởng sau khi sửa. Ghi số test thực tế, không sao chép số 155 cũ thành kết quả mới. Thiếu Supabase Local thì gate real sync ghi BLOCKED với nguyên nhân, không thay bằng mock rồi ghi PASS.

## Acceptance PASS / FAIL

- Lease cũ còn hạn: tab mới không gửi và không reset attempt đang syncing. Hết hạn/acquire thành công: phục hồi rồi gửi đúng mutation ID cũ, không nhân đôi intent.
- Inject lỗi recovery sau acquire: không đọc ready queue, không send, dữ liệu queue giữ nguyên; engine error/disabled và nhả lease của mình. Online event không tự bỏ qua recovery failure.
- Dừng engine khi recovery đang chờ: khi promise hoàn tất không đọc/gửi tiếp, không đổi status của vòng đã dừng.
- Transport abort và native AbortError khi engine còn active: pending + deadline retry hợp lệ; tự thử lại cùng ID rồi ACK, không cần online/outbox event từ bên ngoài.
- Shutdown lúc request đang chạy: mutation còn nguyên payload ở pending, không tăng retryCount, không lên lịch chạy lại engine cũ.
- Pagehide / beforeunload: nhả lease đúng token; có thể acquire token mới. Manager cũ hết hạn gọi release không xóa lease của manager kế nhiệm.
- Real sync: hard navigation chương 1 → chương 2 khi request đang chạy không để mutation kẹt syncing; hai context hội tụ. Cross-tab/account isolation regression vẫn PASS.
- Lint/build/diff không lỗi. Bất kỳ hành vi mất queue, gửi sai tài khoản, retry không tiến triển hoặc stale owner xóa lease mới đều FAIL.

## Các phần 6B.6 vẫn chưa hoàn tất

Giữ nguyên 5 nhóm trong `phase-6b6-audit-followup-test-handoff.md`: (1) handoff journal/claim/scope/rotation và xử lý hai nguồn; (2) unresolved gắn ledger gốc và enqueue/removal atomic; (3) durable recovery cho receipt/batch/ACK/conflict; (4) immutable payload identity và source checksum thật; (5) E2E migration executor, pagination/cloud-present/crash.

Đây là phần còn thiếu của phase hiện tại, không tự chuyển sang đợt sau chỉ vì runner cũ PASS. Chỉ email thật và hosted được hoãn sang đợt online theo quyết định user. Bản vá lease/abort này không tuyên bố đã giải quyết các mục đó.
