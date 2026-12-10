# Web Đọc Tin Tự Động · Người Đồng Hành Viettel

Ứng dụng web (Frontend + Backend Node.js) giúp nhân viên kỹ thuật mở trên điện thoại hoặc máy tính để tự động đọc các bài trong mục **Tin phải đọc** (`https://nguoidonghanh.viettel.vn/tin-chua-doc`), lọc riêng bài có câu hỏi và hỗ trợ **hẹn giờ tự đọc 03:00 sáng hằng ngày**.

## Cách cài đặt & chạy (Windows / Linux VPS)

1. Cài đặt **Node.js 18+** (nếu chưa có).
2. Mở terminal tại thư mục giải nén và chạy:
   ```bash
   npm install
   npm start
   ```
   *(Trên Windows có thể bấm đúp vào file `start_windows.bat`.)*
3. Mở trình duyệt trên máy tính hoặc điện thoại (cùng mạng Wi-Fi/LAN hoặc IP VPS) truy cập:
   `http://localhost:3000` (hoặc `http://<IP-may-tinh>:3000`).

## Cách kết nối tài khoản thật
1. Đăng nhập `https://nguoidonghanh.viettel.vn` trên trình duyệt.
2. Nhấn `F12` → tab **Network** → bấm vào dòng `tin-chua-doc` → copy giá trị dòng **Cookie** trong phần *Request Headers* (hoặc dùng `document.cookie` ở Console nếu cookie không khóa HttpOnly).
3. Dán vào mục **Kết nối tài khoản (Cookie)** trên giao diện web → bấm **Kiểm tra & Đồng bộ**.

## Bảo mật
- Dữ liệu lưu cục bộ trong `data/store.json` trên chính máy chủ của bạn.
- Không gửi mật khẩu hay cookie ra bất kỳ máy chủ bên thứ ba nào.
