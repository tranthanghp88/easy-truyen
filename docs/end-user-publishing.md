# Hướng dẫn Xuất bản Truyện cho Quản trị viên (Admin)

Tài liệu này hướng dẫn chi tiết quy trình đăng truyện mới và cập nhật chương truyện trực tiếp trên giao diện của Novel Reader qua Local HTTP Publisher Bridge.

---

## 1. Thiết lập & Khởi chạy máy chủ cục bộ (Local Server)

Đảm bảo bạn đã cài đặt đầy đủ các cấu hình trong tệp `.env` hoặc `.env.local` trước khi khởi chạy:

*   `PUBLISHER_PORT`: Cổng dịch vụ HTTP Bridge (mặc định là `3006`).
*   `NOVEL_LOCAL_STORAGE_PATH`: Đường dẫn lưu trữ thư viện cục bộ (mặc định là `.local-storage/novels`).
*   `VITE_SUPABASE_URL` và `VITE_SUPABASE_PUBLISHABLE_KEY`: Các thông tin kết nối dịch vụ Supabase dùng để xác thực phiên đăng nhập của Admin.
*   `VITE_PUBLISHER_ENABLED`: Thiết lập thành `true` để kích hoạt tính năng đăng truyện trên giao diện (hoặc tắt bằng cách đặt thành `false`).

### Lệnh chạy máy chủ xuất bản (Local HTTP Bridge):
```bash
npm run server:publisher
```

Máy chủ sẽ phản hồi tại địa chỉ: `http://localhost:3006` và Vite dev server ở port `3005` sẽ tự động chuyển hướng các yêu cầu `/api/publisher/*` đến cổng này.

---

## 2. Giao thức API (Publisher Bridge API)

Dịch vụ HTTP Bridge hỗ trợ hai API chính:

### a. `GET /api/publisher/health`
*   **Mô tả**: Kiểm tra trạng thái hoạt động của máy chủ.
*   **Phản hồi thành công (200)**:
    ```json
    { "status": "ok" }
    ```

### b. `POST /api/publisher/publish`
*   **Mô tả**: Thực hiện xuất bản hoặc cập nhật thông tin tác phẩm. Yêu cầu xác thực tài khoản Admin.
*   **Headers**:
    *   `Authorization: Bearer <Supabase_JWT_Token>`
    *   `Content-Type: multipart/form-data`
*   **Body (Multipart Fields)**:
    *   `command`: Chuỗi JSON tương ứng cấu trúc `PublishBookCommand`.
    *   `cover` (Tùy chọn): File ảnh bìa (định dạng PNG hoặc JPEG, kích thước < 5MB).

---

## 3. Cấu trúc Lệnh xuất bản (`PublishBookCommand`)

Tệp tin JSON gửi lên trường `command` phải tuân thủ cấu trúc sau:

```typescript
interface PublishBookCommand {
  requestId: string;          // Khóa tránh gửi trùng lặp (Idempotency Key - UUID v4)
  mode: "create" | "update";  // Chế độ đăng mới hoặc cập nhật
  bookId: string;             // UUID cố định của tác phẩm
  expectedRevision?: number;  // Phiên bản hiện tại trên server (Bắt buộc với "update")
  book: {
    title: string;            // Tên tác phẩm (tối đa 300 ký tự)
    author: string;           // Tác giả
    description: string;      // Tóm tắt cốt truyện
    status: "ongoing" | "completed";
    tags: string[];           // Danh sách từ khóa
  };
  chapters: Array<{
    number: number;           // Số thứ tự chương (từ 1)
    title: string;            // Tiêu đề chương
    content: string[];        // Danh sách các đoạn văn (paragraphs)
  }>;
}
```

---

## 4. Xử lý Lỗi & Xung đột dữ liệu (Error Handling)

Trình xuất bản phản hồi các mã lỗi chuẩn để giao diện hiển thị thông tin rõ ràng:

1.  **Xung đột Phiên bản (`409 CONFLICT` - Revision Conflict)**:
    *   *Nguyên nhân*: Xảy ra khi một người dùng khác đã cập nhật truyện lên phiên bản mới hơn phiên bản hiện tại bạn đang giữ (`expectedRevision` không khớp thực tế trên server).
    *   *Phản ứng của UI*: Yêu cầu người dùng làm mới dữ liệu và tải lại thông tin truyện mới nhất trước khi chỉnh sửa.
2.  **Khóa đồng thời (`409 LOCK_CONFLICT`)**:
    *   *Nguyên nhân*: Có tiến trình khác đang ghi dữ liệu hoặc giữ khóa tác phẩm đó.
    *   *Phản ứng của UI*: Hiển thị thông báo máy chủ đang bận và yêu cầu thử lại sau vài giây.
3.  **Lỗi xác thực (`401 UNAUTHORIZED` / `403 FORBIDDEN`)**:
    *   *Nguyên nhân*: JWT token không hợp lệ hoặc tài khoản không có quyền Admin (`app_metadata.role !== 'admin'`).
4.  **Trùng khóa Idempotency nhưng khác Payload (`409 CONFLICT`)**:
    *   *Nguyên nhân*: Gửi yêu cầu với cùng `requestId` nhưng thay đổi nội dung bên trong payload.
