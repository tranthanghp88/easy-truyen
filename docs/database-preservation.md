# Future Database Preservation Contract & Integration Guidelines

Tài liệu này định nghĩa giao ước kiến trúc (contract) và các nguyên tắc vàng về bảo toàn cơ sở dữ liệu (Database Preservation) cho các phase tích hợp hệ thống backend/database trong tương lai.

---

## ⚠️ Lưu ý Quan trọng cho Phase 4

> [!WARNING]
> Phiên bản hiện tại `0.4.0` của Novel Reader hoàn toàn sử dụng dữ liệu tĩnh dạng JSON và bộ nhớ cục bộ `localStorage` của trình duyệt.
>
> *   Phase 4 **không tích hợp** bất kỳ hệ thống cơ sở dữ liệu SQL/NoSQL thực tế nào.
> *   Dự án **chưa hỗ trợ và chưa tuyên bố tương thích** với cấu trúc dữ liệu của dự án `a01`. Việc import dữ liệu `a01` trong tương lai sẽ yêu cầu một kịch bản kiểm thử độc lập, audit schema và mẫu dữ liệu cụ thể riêng.

---

## 1. Mười Nguyên tắc Vàng về Bảo toàn Cơ sở dữ liệu (Preservation Rules)

Khi tích hợp backend hoặc cơ sở dữ liệu server ở các phase tiếp theo, hệ thống phải tuân thủ nghiêm ngặt 10 quy tắc sau để bảo toàn dữ liệu người dùng:

1.  **Cập nhật Frontend không được làm ảnh hưởng database**: Quá trình deploy code ứng dụng giao diện (Application Deploy) và việc khởi động lại database (Database Reset/Seed) là hai quy trình hoàn toàn tách biệt.
2.  **Quản lý phiên bản DB độc lập (DB Migration Versioning)**: Mọi thay đổi cấu trúc database phải được quản lý bằng các migration script định danh (Migration IDs/Versions).
3.  **Sao lưu bắt buộc (Backup before migrations)**: Luôn thực hiện backup database trước khi chạy bất kỳ script thay đổi cấu trúc mang tính destructive (xóa cột/bảng/dữ liệu).
4.  **Xác minh bản sao lưu**: Phải kiểm tra và đảm bảo tệp sao lưu hoạt động tốt và có thể khôi phục được trước khi bắt đầu chạy thay đổi cấu trúc.
5.  **Thử nghiệm môi trường Staging**: Mọi script di trú DB phải được thực thi và xác minh thành công trên bản sao dữ liệu môi trường Staging trước khi áp dụng lên Production.
6.  **Ưu tiên thay đổi mang tính tích lũy (Additive Migrations)**: Ưu tiên thêm cột mới, thêm bảng mới, hoặc backfill dữ liệu thay vì xóa bảng cũ hay thay đổi trực tiếp kiểu dữ liệu của cột cũ.
7.  **Phải có kế hoạch Rollback/Recovery**: Mỗi script di trú DB phải đi kèm kịch bản rollback cụ thể hoặc quy trình phục hồi dữ liệu khi có sự cố xảy ra.
8.  **Không sử dụng Seed để thay thế nâng cấp dữ liệu**: Tuyệt đối không dùng lệnh reset database kèm seed mặc định như một phương pháp xử lý cập nhật ứng dụng trên Production.
9.  **Bảo toàn dữ liệu người dùng là ưu tiên tối cao**: Ưu tiên tính toàn vẹn của dữ liệu người dùng hơn sự tiện lợi trong triển khai của nhà phát triển.
10. **Tách biệt phiên bản ứng dụng và phiên bản Database**: Code app có thể nâng cấp liên tục mà không bắt buộc phải nâng cấp cấu trúc DB tương ứng nếu không cần thiết.
