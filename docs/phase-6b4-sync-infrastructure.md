# Hướng dẫn Kỹ thuật - Phase 6B.4: Sync Infrastructure

Tài liệu này hướng dẫn chi tiết cách thức vận hành, các hợp đồng dữ liệu (contracts), và nguyên lý hoạt động của hạ tầng hàng chờ ngoại tuyến (Outbox), Nhật ký giao dịch (Transaction Journal), Khoá đồng bộ (Lease/Lock) và Động cơ đồng bộ (Sync Engine) trong `Novel-Reader`.

---

## 1. Thiết kế Outbox (Bản ghi độc lập)

Để khắc phục rủi ro ghi đè mất mát mutation giữa các tab khi cùng đọc-ghi một mảng JSON, chúng ta lưu trữ mỗi mutation dưới một key `localStorage` riêng:
`novel-reader:user:<userId>:sync-outbox:v1:mutation:<mutationId>`

### APIs chính (`syncOutbox`):
*   `initialize(userId)`: Đảm bảo metadata hàng chờ tồn tại.
*   `enqueue(userId, tabId, mutation)`: Kiểm tra validator, dung lượng (soft limit 1MB, tối đa 1000 items), và ghi mutation độc lập.
*   `listReady(userId, now)`: Trả về danh sách mutation trạng thái `"pending"` đã đến hạn thử lại, sắp xếp theo thời gian tạo.
*   `markSyncing(...)` / `acknowledge(...)` / `scheduleRetry(...)` / `block(...)`.

---

## 2. Nhật ký Giao dịch (Transaction Journal)

Đảm bảo tính nguyên tử (atomicity) khi ghi đồng thời vào dữ liệu local của UI (ví dụ tiến độ đọc) và enqueue vào Outbox:
`novel-reader:user:<userId>:sync-transaction:v1:<transactionId>`

### Các giai đoạn (Stages):
1.  `prepared`: Ghi lại dữ liệu cũ (`beforeRaw`) và checksum dữ liệu mới.
2.  `local-written`: Dữ liệu local mới được ghi thành công.
3.  `outbox-written`: Mutation đã được đẩy vào Outbox thành công.
4.  `completed`: Giao dịch hoàn tất và journal được xoá.

Nếu ứng dụng bị reload khi journal còn sót, hệ thống sẽ chạy quét tự động để rollback local về `beforeRaw` (nếu ở stage `prepared` / `local-written`) hoặc commit hoàn tất (nếu ở stage `outbox-written`).

---

## 3. Quản lý Tranh chấp (Lease & Lock)

### 3.1. Tuần tự hoá Ghi (Write Lock)
*   Sử dụng Web Locks API (`navigator.locks.request("novel-reader-sync-write:<uid>", ...)`) nếu trình duyệt hỗ trợ.
*   *Fallback*: Khóa lưu trữ cục bộ `novel-reader:user:<uid>:sync-write-lock:v1` có cơ chế `lockToken` sinh ngẫu nhiên để xác minh quyền sở hữu, kèm theo timeout 5 giây chống treo.

### 3.2. Quyền gửi Request (Processing Lease)
*   Key: `novel-reader:user:<uid>:sync-lease:v1`
*   Chu kỳ nhịp tim (Heartbeat): **5 giây**.
*   Thời hạn khóa (Lease duration): **20 giây** (Phù hợp để Safari trên iPhone không bị mất khóa khi tab bị treo tạm thời ở background).
*   Chỉ tab giữ lease mới được phép chạy loop xử lý gửi mutation trong Sync Engine.
