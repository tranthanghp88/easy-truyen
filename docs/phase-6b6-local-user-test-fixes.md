# Sửa lỗi thực tế 2026-09-09

Chưa chạy test/lint/build theo yêu cầu người dùng.

## Nguyên nhân và bản sửa

1. Server dev proxy `/novels` sang data server 3001, mặc định đọc `.local-storage/novels`. Index ở đó có truyện mẫu nhưng thiếu thư mục manifest/catalog/chapters. Bổ sung từ `public/novels` chỉ những thư mục mẫu còn thiếu và có cặp ID/slug khớp index. Không ghi đè index, thư mục đã tồn tại hoặc truyện đã nhập. Đây là sửa dữ liệu local bị thiếu, không phải đổi nguồn dữ liệu sang fixture hay xóa dữ liệu người dùng. `.local-storage` bị gitignore nên bản sửa dữ liệu này không nằm trong commit.
2. `src/hooks/useNovelData.ts`: book/chapter/chapter-list bắt đầu ở loading khi có tham số hợp lệ; không hiển thị not-found trước khi request đầu tiên hoàn tất.
3. `src/context/AnonymousDataMigrationProvider.tsx`: refresh thông tin khi mở dialog bằng event; kiểm tra lại dataset trước thực thi, từ chối dataset rỗng hoặc yêu cầu xem lại khi dataset đã thay đổi.
4. `src/components/LocalDataMigrationDialog.tsx`: dataset rỗng có thông báo rõ, disable ba lựa chọn migration; nút Bỏ qua vẫn dùng được.
5. `src/services/anonymousDataMigration.ts`: guard ds-empty trước backup/manifest write, trả lỗi dễ hiểu.

## AG chạy một lần

```powershell
npm run test:unit
npm run lint
npm run build
git diff --check
npm run test:e2e:regression
```

## Acceptance thực tế

- Tại localhost:3005, mở `/truyen/mua-qua-mien-ky-uc/chuong-5`, reload trực tiếp và đi từ thư viện: đọc được chương 5. Các truyện mẫu khác cũng có manifest/catalog/nội dung.
- Không thay đổi hoặc làm mất hai thư mục truyện nhập sẵn `chinh-phu-ngam`, `sieu-cap-than-tuong`.
- Request chậm: hiển thị loading trước khi hoàn tất; không chớp thông báo không tìm thấy truyện/chương.
- Chỉ có thiết lập mặc định: dialog không cho chạy migration ds-empty; Bỏ qua/đóng vẫn hoạt động, không tạo backup/manifest/outbox mới.
- Có dữ liệu khách thật: Keep Local vẫn hoạt động; kiểm tra reload và isolation A/B.
- Dataset đổi khi dialog đang mở: yêu cầu xem lại, không tự áp dụng consent cũ vào dataset mới.

Không dùng bản sửa này để kết luận Merge/cloud ACK/auto-resume đã hoàn thiện; các giới hạn đã ghi ở handoff trước vẫn giữ nguyên.


## Đính chính thư viện theo phản hồi người dùng

Việc bổ sung truyện mẫu trước đó chưa khôi phục đúng thư viện cá nhân. Đã sao lưu index cũ vào `.local-storage/recovery-backups/`, rồi dựng index từ manifest của `sieu-cap-than-tuong` và `chinh-phu-ngam`. Giữ nguyên ID, revision, chương và file của cả hai truyện; các thư mục mẫu không bị xóa nhưng không còn trong index. Đã đọc đối chiếu file chunk mà hai manifest tham chiếu trước khi ghi index. Đây là kiểm tra file tĩnh, không phải test chạy ứng dụng.

Header có link Đăng truyện khi publisher được bật. Trang đích vẫn yêu cầu đăng nhập và role admin; không sửa quyền tài khoản hoặc cơ chế bảo vệ API.

AG/user xác minh sau reload: thư viện hiện Siêu cấp thần tướng (2 chương) và Chinh Phụ Ngâm (1 chương), không còn 6 thẻ truyện mẫu; đọc trực tiếp `/truyen/sieu-cap-than-tuong/chuong-1` và chương 2. Link Đăng truyện hiện rõ; admin mở được form, người chưa đăng nhập/non-admin vẫn bị chặn bởi trang. Chạy các gate đã ghi bên trên một lần; Codex chưa chạy test/build/lint.
