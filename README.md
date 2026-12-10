# Trợ lý Đọc Tin Tự Động · Người Đồng Hành Viettel

Ứng dụng web (Frontend + Backend Node.js) tối ưu cho điện thoại và máy tính, giúp cán bộ nhân viên tự động đọc nhanh các bài trong mục **Tin phải đọc** (`https://nguoidonghanh.viettel.vn/tin-chua-doc`), tự tách riêng bài có câu hỏi bắt buộc trả lời và hỗ trợ **hẹn giờ tự đọc hằng ngày lúc 03:00 sáng**.

## Tính năng chính

- **Đăng nhập trực tiếp:** Hỗ trợ đăng nhập bằng **Mã nhân viên** và **Mật khẩu Thông tin nhân sự** (tự xử lý phiên và CSRF token), không cần thao tác copy Cookie thủ công.
- **Đọc tự động siêu tốc:** Tự quét và đánh dấu đã đọc toàn bộ các bài trong mục *Tin phải đọc* chỉ với 1 chạm, kèm thanh tiến trình và thông báo kết quả rõ ràng.
- **Tách riêng bài có câu hỏi:** Tự động nhận diện các bài chứa câu hỏi/trắc nghiệm bắt buộc trả lời để người dùng bấm vào hoàn thành riêng.
- **Đọc tự động hằng ngày:** Bật lịch chạy ngầm tự động theo khung giờ tuỳ chọn (mặc định `03:00` sáng).

## Cách sử dụng

1. Mở đường dẫn web trên điện thoại hoặc máy tính.
2. Nhập **Mã nhân viên** và **Mật khẩu Thông tin nhân sự** → bấm **Đăng nhập & Đồng bộ ngay**.
3. Bấm **Đọc tự động Tin phải đọc** để xử lý ngay, hoặc gạt công tắc **Đọc tự động hằng ngày**.

## Tự triển khai (Render / VPS / Máy cá nhân)

### Chạy trên Render.com
- **Build Command:** `npm install`
- **Start Command:** `npm start`

### Chạy trên Windows / Linux VPS (Node.js 18+)
```bash
npm install
npm start
```
*(Trên Windows có thể bấm đúp vào file `start_windows.bat`.)*

## Bảo mật
- Phiên làm việc lưu cục bộ trong `data/store.json` trên máy chủ triển khai.
- Hệ thống kết nối trực tiếp tới `https://nguoidonghanh.viettel.vn`, không gửi thông tin đăng nhập ra bên thứ ba.
