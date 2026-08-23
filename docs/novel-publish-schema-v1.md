# Novel Publish Schema v1 Specification

Tài liệu này đặc tả định dạng gói dữ liệu tiểu thuyết tĩnh (JSON) phiên bản `1.0.0` dùng cho Novel Reader.

---

## 1. Cấu Trúc Thư Mục Gói Truyện (Directory Layout)
Mỗi cuốn sách sẽ được xuất bản dưới dạng một thư mục tĩnh nằm trong thư mục `/public/novels/`:
```
novels/
├── index.json                        # Thư mục chung chứa danh sách truyện (Library Manifest)
└── <book-slug>/                      # Thư mục của cuốn sách cụ thể
    ├── manifest.json                 # Cấu hình cuốn sách (Book Manifest)
    ├── catalog/                      # Thư mục lưu siêu dữ liệu mục lục (Catalog Chunks)
    │   ├── 1.json
    │   └── 2.json
    └── chapters/                     # Thư mục lưu nội dung chữ của chương (Content Chunks)
        ├── 1.json
        └── 2.json
```

---

## 2. Đặc Tả Giao Ước Dữ Liệu (Data Contracts)

### 2.1. Library Manifest (`index.json`)
Chứa danh sách tất cả các cuốn sách có sẵn trong hệ thống.
* **Đường dẫn**: `/novels/index.json`
* **Cấu trúc JSON**:
  ```json
  {
    "schemaVersion": "1.0.0",
    "books": [
      {
        "id": "rain",
        "slug": "mua-qua-mien-ky-uc",
        "title": "Mưa qua miền ký ức",
        "author": "An Nhiên",
        "description": "Mô tả ngắn...",
        "cover": "typographic",
        "status": "ongoing",
        "totalChapters": 2240,
        "tags": ["Tiểu thuyết", "Tình cảm"],
        "updatedAt": "2026-08-18T08:00:00Z",
        "hasAudio": true,
        "color": "coral"
      }
    ]
  }
  ```

### 2.2. Book Manifest (`manifest.json`)
Cấu hình chi tiết của cuốn sách, kích thước phân chia và sơ đồ mã băm của catalog/content chunks.
* **Đường dẫn**: `/novels/<book-slug>/manifest.json`
* **Cấu trúc JSON**:
  ```json
  {
    "schemaVersion": "1.0.0",
    "book": {
      "id": "rain",
      "slug": "mua-qua-mien-ky-uc",
      "title": "Mưa qua miền ký ức",
      "author": "An Nhiên",
      "description": "Mô tả ngắn...",
      "cover": "typographic",
      "status": "ongoing",
      "totalChapters": 2240,
      "tags": ["Tiểu thuyết", "Tình cảm"],
      "updatedAt": "2026-08-18T08:00:00Z",
      "hasAudio": true,
      "color": "coral"
    },
    "catalogChunkSize": 500,
    "contentChunkSize": 50,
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

### 2.3. Catalog Chunk (`catalog/:num.json`)
Danh sách siêu dữ liệu (Metadata) rút gọn của một khoảng chương sách để hiển thị danh mục nhanh.
* **Đường dẫn**: `/novels/<book-slug>/catalog/<chunkNumber>.json`
* **Quy tắc chunking**: Phân chia theo khoảng chapter number (Ví dụ: `catalogChunkSize: 500` thì tệp `1.json` chứa chương 1–500, `2.json` chứa chương 501–1000).
* **Cấu trúc JSON**:
  ```json
  {
    "schemaVersion": "1.0.0",
    "chunkNumber": 1,
    "chapters": [
      {
        "id": "rain-1",
        "bookId": "rain",
        "number": 1,
        "slug": "chuong-1",
        "title": "Người trở về",
        "audio": {
          "src": "/audio/rain/1.mp3",
          "duration": 1122
        }
      }
    ]
  }
  ```
* **Lưu ý**: Siêu dữ liệu âm thanh `audio` là tùy chọn.

### 2.4. Chapter Content Chunk (`chapters/:num.json`)
Chứa nội dung chữ thực tế của một khoảng chương sách để nạp theo nhu cầu (on-demand).
* **Đường dẫn**: `/novels/<book-slug>/chapters/<chunkNumber>.json`
* **Quy tắc chunking**: Phân chia theo khoảng chapter number (Ví dụ: `contentChunkSize: 50` thì tệp `1.json` chứa nội dung chương 1–50, `2.json` chứa nội dung chương 51–100).
* **Cấu trúc JSON**:
  ```json
  {
    "schemaVersion": "1.0.0",
    "chunkNumber": 1,
    "chapters": {
      "1": [
        "Đoạn văn thứ nhất của chương 1.",
        "Đoạn văn thứ hai của chương 1."
      ],
      "2": [
        "Đoạn văn thứ nhất của chương 2."
      ]
    }
  }
  ```

---

## 3. Quy Tắc Toàn Vẹn Dữ Liệu (Integrity & Validation Rules)

1. **Phiên bản Schema (schemaVersion)**: Bắt buộc khớp chính xác chuỗi `"1.0.0"`.
2. **Kích thước chunk**: `catalogChunkSize` và `contentChunkSize` phải là các số nguyên dương hợp lệ.
3. **Chương sách (Chapter)**:
   - `number` phải là số nguyên dương (`>= 1` và `<= totalChapters`).
   - `slug` là chuỗi không rỗng, hợp lệ cho URL.
   - Siêu dữ liệu chương phải nằm đúng trong khoảng ranh giới được quy ước bởi `chunkNumber` và kích thước chunk tương ứng.
   - Không được trùng lặp `id` hoặc `number` của chương trong cùng một cuốn sách.
   - Danh sách chương trong mục lục (Catalog Chunk) phải được sắp xếp tăng dần theo `number`.
4. **Nội Dung (Content)**:
   - Các đoạn văn bản (`paragraphs`) phải là mảng các chuỗi không rỗng sau khi trim.
   - Khóa bản đồ của nội dung (Content key) phải khớp với `number` của chương và có siêu dữ liệu tương ứng trong catalog.
5. **Âm Thanh (Audio)**:
   - Siêu dữ liệu `duration` phải là số hữu hạn không âm (Không chấp nhận `NaN`, `Infinity` hoặc số âm).

---

## 4. Chính Sách Phiên Bản (Versioning Policy)

- Chỉ hỗ trợ chính xác phiên bản `1.0.0` cho Phase 2.
- Các thay đổi cấu trúc gây phá vỡ tính tương thích ngược trong tương lai bắt buộc phải nâng cấp lên phiên bản lớn hơn (e.g. `2.0.0`) và định cấu hình phiên bản tương ứng.
- Không thay đổi ý nghĩa của bất kỳ trường nào khi vẫn giữ nguyên định danh phiên bản.
