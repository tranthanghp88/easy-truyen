# Release & Rollback Strategy

Tài liệu này hướng dẫn chi tiết quy trình phát hành (Release) và khôi phục (Rollback) của ứng dụng Novel Reader phiên bản `0.4.0` trở đi.

---

## 1. Quy trình Phát hành (Release Workflow)

Mỗi lần triển khai phiên bản mới lên môi trường kiểm thử (Staging) hoặc chính thức (Production), nhà phát triển hoặc hệ thống tích hợp liên tục (CI) cần thực thi theo thứ tự các bước nghiêm ngặt sau:

1.  **Kiểm tra cú pháp & Quy chuẩn Code (Lint)**:
    ```bash
    npm run lint
    ```
2.  **Chạy toàn bộ bộ kiểm thử Unit (Unit Tests)**:
    ```bash
    npm run test:unit
    ```
3.  **Biên dịch mã nguồn (Build)**:
    ```bash
    npm run build
    ```
4.  **Xác thực Fallback SPA (SPA Rewrites)**:
    ```bash
    npm run verify:spa
    ```
    *Lệnh này sẽ tự động kiểm tra `_redirects`, `vercel.json` ở project root, chạy server preview giả lập, truy vấn deep links và static assets.*
5.  **Chạy bộ kiểm thử E2E (Playwright E2E Tests)**:
    ```bash
    npm run test:e2e
    ```
6.  **Đánh dấu phiên bản (Semantic Versioning & Git Tags)**:
    *   Tăng phiên bản trong `package.json` theo quy chuẩn Semantic Versioning: `MAJOR.MINOR.PATCH`.
    *   Tạo thẻ Git tag tương ứng, ví dụ: `v0.4.0`.

---

## 2. Quy trình Khôi phục (Rollback Strategy)

Nếu phát hiện lỗi nghiêm trọng sau khi phát hành phiên bản mới lên Production, cần thực hiện rollback mã nguồn ngay lập tức về bản build hoạt động tốt gần nhất (previous known-good build).

### Nguyên tắc bảo vệ dữ liệu khi Rollback:
1.  **Không tự ý xóa dữ liệu người dùng**: Rollback mã nguồn tuyệt đối không được tự động xóa hoặc reset các key `localStorage` của người dùng.
2.  **Khả năng tương thích ngược của Dữ liệu**:
    *   Nếu bản phát hành lỗi **không làm thay đổi cấu trúc dữ liệu** (không nâng cấp schema version registry): Quá trình rollback an toàn 100%, người dùng không bị mất tiến trình.
    *   Nếu bản phát hành lỗi **có nâng cấp schema version** (ví dụ: nâng `progress` từ v2 lên v3):
        *   Khi rollback về phiên bản app cũ hơn (chỉ hiểu `progress` tối đa v2), app cũ sẽ phát hiện dữ liệu ở v3 (lớn hơn cấu trúc nó hỗ trợ).
        *   App sẽ tự động chuyển sang chế độ **`read-only-future-schema`**, hiển thị banner cảnh báo đỏ rõ ràng trên giao diện, và **chặn tất cả các thao tác ghi đè** để bảo vệ dữ liệu v3 mới của người dùng không bị phá hỏng.
3.  **Khôi phục từ Bản sao lưu (Backup Recovery)**:
    *   Mỗi lần chạy di trú dữ liệu (migration), app luôn tạo một tệp sao lưu thô dạng `novel-reader:backup:<timestamp>:<rand>` trong localStorage.
    *   Nếu quá trình cập nhật bị hỏng giữa chừng, hệ thống tự động rollback về bản backup đã xác minh này thông qua checksum validation.
