# Kiến trúc Lưu trữ Dữ liệu Ngoài (Novel Storage & CDN Architecture)

Tài liệu này đặc tả cấu trúc sắp xếp tệp tin trên kho lưu trữ dữ liệu ngoài (Local Directory / Cloudflare R2 / CDN) và chính sách quản lý cache.

## 1. Sắp xếp cấu trúc tệp tin trên Storage (Data Layout)
Toàn bộ dữ liệu truyện được lưu trữ dưới cấu trúc thư mục sau:

```text
<storage-root>/
├── index.json                        # Mục lục toàn bộ truyện (Library Index)
└── <book-slug>/                      # Thư mục riêng của từng truyện
    ├── manifest.json                 # Cấu hình siêu dữ liệu & bản đồ trỏ chunk băm
    ├── cover.jpg                     # Ảnh bìa (hoặc cover.png, cover.webp)
    ├── catalog/                      # Thư mục chứa mục lục chương
    │   ├── 1.a1b2c3d4.json           # Chunk chứa danh sách metadata chương (đã băm)
    │   └── 2.e5f6g7h8.json
    └── chapters/                     # Thư mục chứa nội dung chi tiết chương
        ├── 1.b8c7d6e5.json           # Chunk chứa nội dung văn bản (đã băm)
        └── 2.f4g3h2j1.json
```

---

## 2. Giao dịch Xuất bản và Bản đồ Chunk Băm (Hashed Chunk Mapping)

Để đảm bảo tính nhất quán dữ liệu ở mức nguyên tử (atomic) và tránh xung đột khi tải mạng chậm:
*   Mỗi tệp chunk trong thư mục `catalog/` và `chapters/` đều chứa mã băm nội dung SHA-256 (độ dài 16 ký tự) trong tên tệp (ví dụ: `1.a1b2c3d4.json`).
*   Tệp `manifest.json` của truyện quản lý danh sách băm này:
    ```json
    {
      "schemaVersion": "1.0.0",
      "book": { ... },
      "catalogChunkSize": 100,
      "contentChunkSize": 10,
      "catalogChunks": {
        "1": "a1b2c3d4",
        "2": "e5f6g7h8"
      },
      "contentChunks": {
        "1": "b8c7d6e5",
        "2": "f4g3h2j1"
      },
      "revision": 3
    }
    ```
*   **Thứ tự xuất bản**:
    1.  Tải lên các file chunk băm mới. Các file này có tên độc nhất, do đó không ghi đè lên các tệp tin đang được sử dụng của người dùng.
    2.  Tải lên ảnh bìa mới.
    3.  Tải lên file `manifest.json` cập nhật (trỏ sang các mã băm chunk mới). Đây là thời điểm commit chính của truyện.
    4.  Tải lên file mục lục hệ thống `index.json`. Đây là thời điểm commit chính của thư viện.
*   **Tương thích ngược**: Trình đọc của client (`JsonNovelRepository`) hỗ trợ tự động nhận diện cả các gói dữ liệu cũ (chưa cấu hình map chunk băm), tự động fallback tìm tệp tin dạng truyền thống `<chunkNumber>.json`.

---

## 3. Chính sách bộ nhớ đệm (Caching & CDN Policy)

Để tối ưu hóa chi phí băng thông đồng thời đảm bảo nội dung mới hiển thị ngay lập tức:

1.  **Các tệp Chunk Băm (`catalog/*`, `chapters/*`)**:
    *   *Chính sách*: **Cache vĩnh viễn (Immutable Cache)**.
    *   *Headers*: `Cache-Control: public, max-age=31536000, immutable`.
    *   *Lý do*: Tên tệp thay đổi khi nội dung thay đổi. Không sợ stale cache.
2.  **Các tệp Điểm chốt (`manifest.json`, `index.json`)**:
    *   *Chính sách*: **Không cache cứng (Must Revalidate / No Cache)**.
    *   *Headers*: `Cache-Control: no-cache` hoặc `max-age=0, must-revalidate`.
    *   *Lý do*: Giúp trình duyệt luôn gửi request kiểm tra tính tươi mới của manifest lên máy chủ. Máy chủ có thể trả về HTTP 304 (Not Modified) nếu không có chương mới, tối ưu băng thông.
3.  **Làm mới thủ công (Bypass Cache)**:
    *   Khi người dùng kích hoạt hành động làm mới truyện hoặc mở lại chi tiết truyện, Repository có thể chèn timestamp truy vấn `?t=<timestamp>` một lần duy nhất lên manifest để bypass hoàn toàn các proxy cứng.
