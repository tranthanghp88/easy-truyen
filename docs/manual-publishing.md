# Hướng dẫn xuất bản thủ công (Manual Publishing)

Bộ công cụ Publisher CLI giúp bạn thêm/sửa truyện và chương mới trực tiếp vào kho lưu trữ dữ liệu ngoài mà không cần biên dịch hay redeploy mã nguồn React.

## 1. Cấu trúc thư mục nhập liệu (Input Folder Structure)
Mỗi truyện chuẩn bị xuất bản cần nằm trong một thư mục đầu vào riêng, có cấu trúc như sau:

```text
my-book-folder/
├── book.json          # Cấu hình siêu dữ liệu của truyện
├── cover.jpg          # Ảnh bìa (hỗ trợ .jpg, .jpeg, .png, .webp)
└── chapters/          # Thư mục chứa các chương (bản cập nhật delta)
    ├── 1.txt          # File dạng text (dòng 1 là Tiêu đề, phần còn lại là Nội dung)
    ├── 2.json         # File dạng JSON
    └── 3.txt
```

### Chi tiết cấu hình `book.json`
```json
{
  "slug": "vinh-hang-chi-mon",
  "title": "Vĩnh Hằng Chi Môn",
  "author": "Vy Nhân",
  "description": "Một thế giới huyền huyễn tu chân kỳ bí...",
  "cover": "cover.jpg",
  "status": "ongoing",
  "tags": ["Huyền Huyễn", "Tu Chân"],
  "color": "#1a2a3a",
  "catalogChunkSize": 100,
  "contentChunkSize": 10
}
```
*Lưu ý:*
*   Khi xuất bản lần đầu tiên, nếu bạn bỏ trống trường `id`, publisher sẽ tự động tạo UUID ngẫu nhiên và ghi ngược lại vào file `book.json` của bạn.
*   Khi cập nhật truyện đã tồn tại, file `book.json` bắt buộc phải giữ nguyên ID cũ này.

### Định dạng Chương trong `chapters/`
1.  **Định dạng văn bản (.txt)**:
    *   Dòng đầu tiên: Tiêu đề chương (ví dụ: `Tiết tử` hoặc `Chương 1: Khởi đầu`).
    *   Các dòng tiếp theo: Phân tách các đoạn văn bằng cách xuống dòng (2 lần hoặc 1 lần). Các đoạn văn được trim và làm sạch tự động.
2.  **Định dạng cấu trúc (.json)**:
    *   Cấu trúc JSON bắt buộc:
        ```json
        {
          "title": "Chương 2: Gặp Gỡ",
          "content": [
            "Đoạn văn thứ nhất...",
            "Đoạn văn thứ hai..."
          ],
          "audio": {
            "src": "audio_url_neu_co.mp3",
            "duration": 240
          }
        }
        ```

---

## 2. Các lệnh CLI xuất bản

Khởi chạy CLI bằng trình thực thi `tsx`:

### Kiểm tra thử (`--dry-run`)
Dry-run cho phép bạn kiểm tra và tính toán trước các thay đổi (NEW, MODIFIED, UNCHANGED) và danh sách tệp sẽ ghi đĩa mà không thực sự ghi đè bất kỳ dữ liệu nào. Lệnh này cũng đảm bảo an toàn không thay đổi file nguồn `book.json` của bạn.
```bash
npm run publish:dry-run -- <duong_dan_thu_muc_truyen>
```

### Xuất bản lên Local storage
```bash
npm run publish:local -- <duong_dan_thu_muc_truyen>
```
Dữ liệu sẽ được xuất bản vào thư mục được cấu hình qua biến môi trường `NOVEL_LOCAL_STORAGE_PATH` (hoặc thư mục mặc định `.local-storage/novels`).

### Hoàn tác (Rollback) theo Publish ID
Mỗi lần xuất bản thành công sẽ sinh ra một Publish ID duy nhất và lưu nhật ký tại `.publisher/journals/<publish-id>.json`. Để hoàn tác và khôi phục về trạng thái ngay trước thời điểm xuất bản đó:
```bash
npm run publish:rollback -- <publish-id>
```
Lệnh này sẽ khôi phục lại file `manifest.json` và `index.json` dự phòng cũ. 

Nếu bạn cần thực hiện một **rollback phá hủy cưỡng bức** (bất chấp sai lệch mã băm index/manifest sau đó), bạn phải sử dụng cờ kép xác thực:
```bash
npm run publish:rollback -- <publish-id> --force --confirm-destructive-rollback
```

## 3. Cơ chế Khóa và Tranh Chấp Đồng Thời (Locks & Concurrency)
Publisher CLI triển khai cơ chế khóa độc quyền ở mức nguyên tử:
1.  **Book Lock**: Khóa truyện đang được xuất bản (ngăn 2 tiến trình sửa cùng một truyện).
2.  **Library Index Lock**: Khóa chỉ mục chung `index.json`.

### Hành vi Fail-Fast
CLI được thiết kế hoạt động theo cơ chế **Fail-Fast** khi gặp tranh chấp khóa. Tiến trình sẽ dừng ngay lập tức với mã lỗi Exit Code `1` nếu phát hiện khóa đã bị tiến trình khác chiếm giữ (thay vì xếp hàng chờ đợi vô thời hạn).

Nếu bạn tích hợp công cụ xuất bản tự động hoặc gọi nhiều luồng song song, **phía gọi (caller/orchestrator)** cần chủ động cài đặt cơ chế retry (thử lại sau một khoảng thời gian chờ, ví dụ: 200ms) để đảm bảo đồng bộ hóa trơn tru.

---

## 4. Xuất bản qua giao diện Web (Web Publishing UI)
Để xuất bản thông qua giao diện quản trị Admin trên Web, hãy tham khảo tài liệu [Hướng dẫn Xuất bản Giao diện](file:///c:/a05/docs/end-user-publishing.md) và chạy máy chủ dịch vụ Local HTTP Bridge.
