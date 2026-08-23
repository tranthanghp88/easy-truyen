# Deployment & SPA Routing Configuration

Tài liệu này hướng dẫn định cấu hình triển khai mã nguồn tĩnh cho ứng dụng Novel Reader trên các nhà cung cấp dịch vụ hosting tĩnh (static hosting / CDN) phổ biến.

---

## 1. Khai báo Fallback cho SPA Routing (Direct Deep Links)

Novel Reader là một ứng dụng SPA (Single Page Application) sử dụng React Router. Khi người dùng truy cập trực tiếp vào các đường dẫn sâu (Direct Deep Links) như:
*   `/truyen/nguoi-giu-nhung-vi-sao`
*   `/truyen/nguoi-giu-nhung-vi-sao/chuong-1`

Hoặc nhấn F5 / tải lại trang (reload) khi đang đọc truyện, máy chủ web tĩnh cần phải trả về tệp gốc `/index.html` thay vì thông báo lỗi `404 Not Found`.

Để giải quyết vấn đề này, các cấu hình sau đây được tích hợp sẵn trong mã nguồn dự án:

### 1.1. Cấu hình cho Cloudflare Pages và Netlify (`public/_redirects`)
Tệp `_redirects` được lưu trữ tại thư mục `/public/` và sẽ tự động copy vào thư mục `/dist/` sau khi build:
```text
/*   /index.html   200
```
Quy tắc trên hướng dẫn máy chủ chuyển hướng toàn bộ các request không khớp với tệp tĩnh thực tế về `/index.html` với mã phản hồi HTTP `200`.

### 1.2. Cấu hình cho Vercel (`vercel.json` ở project root)
Tệp `vercel.json` định nghĩa quy tắc viết lại đường dẫn (rewrites) tĩnh:
```json
{
  "rewrites": [
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
```

---

## 2. Quy trình kiểm tra SPA tĩnh (Static Build QA Validation)

Trước khi thực hiện release hay triển khai, kịch bản tự động `verify:spa` sẽ khởi động kiểm tra:
1.  Đảm bảo tệp `dist/_redirects` có mặt sau khi chạy `npm run build`.
2.  Xác nhận tệp `vercel.json` hợp lệ tại thư mục gốc.
3.  Chạy preview server giả lập, tạo request deep link để kiểm định việc trả về HTML và static assets hoạt động chính xác.

Sử dụng lệnh sau để thực thi:
```bash
npm run build
npm run verify:spa
```
*(Kết quả mong đợi: **🎉 SPA Fallback Verification: ALL TESTS PASSED!**)*
