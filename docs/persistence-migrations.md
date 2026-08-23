# Persistence & Data Migrations Architecture

Tài liệu này mô tả chi tiết kiến trúc lưu trữ, các phân vùng khóa (storage keys partitions), cơ chế sao lưu dữ liệu (backups), di trú (migrations) và xử lý phục hồi của ứng dụng Novel Reader.

---

## 1. Phân loại Khóa Lưu trữ (Storage Partitions)

Để quản lý an toàn và tránh việc sao lưu trùng lặp hoặc tự xóa nhầm các tệp khôi phục, toàn bộ khóa `localStorage` bắt đầu với `novel-reader:` được chia thành 4 phân vùng chính:

1.  **`migrationSourceKeys`**:
    *   `novel-reader:reading-progress:v1` (Nguồn dữ liệu cũ của phiên bản trước, chỉ dùng để đọc di trú, không ghi).
2.  **`managedCurrentKeys`**: Các dữ liệu hiện tại của người dùng được kiểm soát phiên bản và sao lưu khi cập nhật ứng dụng:
    *   `novel-reader:reading-progress:v2` (Tiến trình đọc chi tiết - version 2)
    *   `novel-reader:audio-progress:v1` (Tiến trình nghe audio - version 1)
    *   `novel-reader:reader-settings:v1` (Cài đặt hiển thị cỡ chữ, chiều rộng - version 1)
    *   `novel-reader:player-settings:v1` (Cài đặt tốc độ nghe, tự chuyển chương - version 1)
    *   `novel-reader:bookmarks:v1` (Danh sách dấu trang - version 1)
    *   `novel-reader:reading-history:v1` (Lịch sử đọc - version 1)
    *   `novel-reader:chapter-states:v1` (Trạng thái đọc xong/đang đọc của chương - version 1)
    *   `novel-reader:theme:v1` (Theme preference được chọn - version 1)
3.  **`metadataKeys`**: Khóa thông tin quản lý của hệ thống lưu trữ:
    *   `novel-reader:schema-versions:v1` (Chứa ánh xạ phiên bản hiện tại của từng schema)
    *   `novel-reader:migration-journal:v1` (Nhật ký giao dịch di trú dữ liệu)
4.  **`backupKeys`**:
    *   `novel-reader:backup:<timestamp>:<rand>` (Tệp sao lưu thô nén dạng JSON envelope)

---

## 2. Quy trình Sao lưu & Phục hồi dữ liệu (Backup & Rollback)

### 2.1. Cấu trúc Tệp sao lưu (Backup Envelope)
Mỗi tệp sao lưu được lưu trữ dưới dạng một chuỗi JSON thô chứa dữ liệu nguyên bản chưa được phân tích cấu trúc, bao gồm cả trạng thái chưa từng tồn tại của các key dưới dạng `null`:
```typescript
interface BackupEnvelope {
  formatVersion: number;
  createdAt: string;
  appVersion: string;
  entries: Record<string, string | null>; // raw string hoặc null
}
```
*   **Trạng thái absent (null)**: Giúp khôi phục chính xác trạng thái ban đầu của hệ thống. Nếu một key trước migration chưa từng tồn tại (giá trị `null`), khi rollback hệ thống sẽ thực thi lệnh `localStorage.removeItem(key)`.

### 2.2. Kiểm tra tính toàn vẹn (Checksum Verification)
Trước khi ghi nhật ký di trú, hệ thống đọc lại tệp backup vừa ghi, so khớp từng thuộc tính thô và tính toán một mã `checksum` đại diện (Polynomial rolling hash). Mã này được lưu vào `MigrationJournal` cùng tham chiếu `backupKey`. Lệnh rollback chỉ khôi phục dữ liệu nếu checksum của tệp backup khớp hoàn toàn với checksum trong journal.

### 2.3. Hạn mức lưu trữ & Lỗi đầy bộ nhớ (Quota Handling)
*   **Pruning**: Hàm `createBackupEnvelope()` chịu trách nhiệm duy trì tối đa 5 tệp sao lưu gần nhất dựa theo thứ tự lexicographical của ISO timestamp.
*   **Journal lock**: Các tệp backup đang được tham chiếu bởi một nhật ký di trú `"running"` hoặc `"failed"` tuyệt đối không được tự động xóa bỏ (prune).
*   **Quota Error**: Lệnh lưu trữ người dùng bình thường (`writeUserData`) và lệnh ghi khôi phục (`writeInternalRaw`) khi gặp `QuotaExceededError` sẽ ném thẳng lỗi ra ngoài. Nếu không thể tạo tệp sao lưu mới thành công do quota đầy, quá trình migration **không bao giờ được bắt đầu**.

---

## 3. Nhật ký Giao dịch (Migration Journal)

Khi chạy di trú, hệ thống sử dụng nhật ký để đảm bảo tính an toàn:
1.  Ghi nhật ký `novel-reader:migration-journal:v1` với trạng thái `"running"`.
2.  Nếu app bị tắt hoặc crash giữa chừng, ở lần khởi động kế tiếp, app phát hiện trạng thái `"running"` trong journal $\rightarrow$ tự động thực hiện rollback khôi phục lại dữ liệu cũ từ backup, xóa tệp journal cũ hoặc chuyển trạng thái thành `"failed"`, đồng thời chuyển app sang chế độ `"recovery"` mode (read-only cảnh báo lỗi). Không tự động thử chạy lại di trú trong cùng một boot session để tránh lặp vô hạn.
3.  Nếu di trú thành công tốt đẹp, registry phiên bản được cập nhật và tệp journal được dọn dẹp sạch sẽ.
