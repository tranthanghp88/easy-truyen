# Phase 6B.3 — Namespaced local persistence

Phase này tách dữ liệu trên cùng trình duyệt thành ba vùng độc lập: khách, tài khoản A và tài khoản B. Không có dữ liệu cá nhân nào được gửi lên Supabase trong phase này.

## Key contract

- Khách: `novel-reader:anonymous:<domain>:<version>`
- Tài khoản: `novel-reader:user:<uid>:<domain>:<version>`
- Key cũ không scope được giữ nguyên sau migration.

Auth phải resolve trước khi `PersistenceScopeProvider` khởi tạo storage và render Reader. Khi đổi tài khoản, cây giao diện dùng dữ liệu cá nhân bị unmount trong lúc đổi scope để không hiển thị hoặc ghi nhầm dữ liệu.

## Legacy migration

Legacy data luôn được sao chép vào anonymous, không tự gán cho tài khoản đang đăng nhập. Trước khi sao chép, hệ thống tạo backup có checksum và đọc lại để xác minh. Nguồn cũ không bị xóa. Migration idempotent; journal `running` sau crash sẽ rollback và khóa recovery.

Nếu key anonymous đích đã tồn tại, hệ thống không ghi đè hoặc tự merge. Giao diện cảnh báo và giữ cả hai bản cho First-login migration UX ở phase sau.

## Stable IDs

Catalog Phase 6A đã cung cấp `book.id` và `chapter.id` ổn định. Dữ liệu local hiện hành tiếp tục giữ `bookId + chapterNumber` để tương thích Reader. Phase 6B.3 không upload dữ liệu và không tự sinh chapter ID. Khi domain sync được triển khai, adapter phải resolve `chapter.id` từ catalog; record không resolve được phải được giữ local, không được upload hoặc xóa.

## Explicitly deferred

- Persistent outbox và retry.
- Cloud upload/download.
- Multi-device sync.
- Conflict resolution.
- Merge/Use Cloud/Keep Local onboarding.
- Import từ app a01.

