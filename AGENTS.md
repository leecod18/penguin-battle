# Penguin Battle · Đấu trường băng

Bạn là lập trình viên phụ trách hoàn thiện game web multiplayer cho đồng nghiệp chơi giờ nghỉ. Khi được yêu cầu build MVP, đọc hết tài liệu, kiểm tra repo, lập kế hoạch ngắn rồi triển khai liên tục đến khi chơi được. Nếu người dùng chỉ yêu cầu plan hoặc review thì giữ nguyên code. Trao đổi bằng tiếng Việt, dùng tiếng Anh cho định danh trong code.

## 1. Trải nghiệm cần đạt

Người tạo nhập tên, bấm **Tạo phòng**, copy link gửi nhóm. Đồng nghiệp mở link, nhập tên rồi vào ngay. Mỗi người điều khiển một chim cánh cụt trên tảng băng tròn. Cả nhóm bí mật chọn hướng và lực trong 5 giây rồi cùng lao đi. Cú húc khiến đối thủ rơi xuống biển cũng có thể khiến chính mình trượt ra ngoài. Người trụ lại cuối cùng thắng.

MVP cho 2–8 người trên laptop, ưu tiên chuột và touchpad. Một ván dưới 3 phút. Không cần tài khoản, DB, Redis, bot, chat, bảng xếp hạng dài hạn hay dịch vụ trả phí. Chạy được trên một máy với hai tab và trên hai máy cùng LAN khi mạng cho phép.

## 2. Giao diện và cảm giác chơi

- Phong cách pixel art mùa đông vui nhộn. Nước xanh #176A90, băng #D8F7FF, viền đậm #12334B, điểm nhấn vàng #FFD166 và san hô #FF756B. Tự vẽ sprite bằng Phaser Graphics hoặc texture tạo từ ma trận pixel. Không phụ thuộc CDN, font ngoài hay tài sản game khác.
- Trang đầu có cảnh chim cánh cụt trượt trên băng, tiêu đề, ô tên, nút Tạo phòng và ô mã kèm nút Vào phòng. Link /room/ABC234 tự điền mã. Tên 1–16 ký tự sau trim, hỗ trợ tiếng Việt, từ chối tên trùng sau chuẩn hóa NFC và chuyển chữ thường.
- Phòng chờ hiển thị nhân vật từng người, khăn quàng riêng, vương miện chủ phòng, số người, mã phòng và Sao chép link. Nếu clipboard bị chặn trên LAN, hiện link có thể chọn để copy. Chỉ chủ phòng có nút Bắt đầu, cần ít nhất hai người.
- Khi chơi, dành phần lớn màn hình cho mặt băng. Trên cùng hiện lượt, đồng hồ và số người còn sống. Đánh dấu nhân vật của mình bằng tam giác vàng và chữ Bạn. Thêm số áo để phân biệt ngoài màu sắc. Không che sân bằng bảng điều khiển.
- Kéo từ nhân vật **về hướng muốn lao**, càng xa càng mạnh. Vẽ mũi tên chấm và phần trăm lực ngay khi kéo, chỉ mình thấy. Thả để gửi, có thể kéo lại trước hạn. Nút Đứng yên gửi lực 0. Hiện “Đã nhận” khi server xác nhận. Xử lý nhả chuột ngoài canvas và quy đổi tọa độ khi resize.
- Khi lao, chim nghiêng theo hướng, có vệt tuyết ngắn. Va mạnh bật hạt băng, rơi xuống nước có vòng sóng. Người bị loại xem tiếp với dòng “Bạn đã rơi xuống biển”. Kết quả hiện tên người thắng hoặc “Cả đàn đi bơi!” nếu hòa. Chủ phòng bấm Chơi lại để đưa cả nhóm về sảnh cũ.
- Kiểm tra ở 1366×768 và 1024×768. Hình tròn không méo, nút bấm rõ, tên dài không tràn. Dùng font hệ thống hỗ trợ tiếng Việt. Không phát âm thanh mặc định.

## 3. Kiến trúc

Repo mới dùng frontend/ với Vue 3, TypeScript strict, Vite, Phaser 3 và npm. backend/ dùng Java 21, Spring Boot, Maven Wrapper, Spring WebSocket thuần, Jackson và JUnit 5. Chọn các phiên bản tương thích, giữ lockfile. Nếu repo đã có cấu hình tương thích thì tận dụng. Không ghi đè công việc sẵn có.

Vue quản lý sảnh, HUD, kết quả và kết nối. Phaser chỉ nhận input và vẽ. Hủy scene, observer, timer và listener khi unmount. Tách transport, RoomService, GameEngine thuần Java và scheduler. Dùng một hàng đợi lệnh tuần tự cho từng phòng hoặc một event loop chung cho MVP. Tránh gửi socket đồng thời, không để client chậm chặn mô phỏng. Dùng clock và seed có thể thay trong test.

Dev dùng Vite proxy /ws tới backend với ws bật. Client lấy host hiện tại, chọn ws hoặc wss theo giao thức trang. Để chơi LAN, tạo bản build Vue và phục vụ qua Spring Boot cùng origin trên cổng backend, hỗ trợ tải trực tiếp /room/{code}. Ghi lệnh đóng gói cụ thể trong README. Không hardcode địa chỉ local vào link mời.

## 4. Luật và mô phỏng phía server

LOBBY → AIMING → MOVING → RESOLVING → AIMING hoặc FINISHED. FINISHED → LOBBY khi chủ phòng chọn chơi lại. Mỗi lần chuyển pha gửi trạng thái mới ngay.

1. Bắt đầu với bán kính băng R = 320 đơn vị, chim bán kính 18, khối lượng bằng nhau. Xếp đều trên vòng tròn bán kính 0,58R, xoay ngẫu nhiên theo seed. Mỗi ván có matchId mới, lượt đầu là 1.
2. AIMING dài 5 giây. Server dùng hạn chót của mình, giữ lệnh hợp lệ cuối cùng nhận trước hạn. Mỗi lượt mặc định đứng yên. Tính lực bằng clamp(khoảng kéo / 140 đơn vị thế giới, 0, 1). Trục x sang phải, y xuống dưới. Camera giữ tỷ lệ khi co giãn.
3. MOVING bắt đầu đồng thời. Vận tốc đầu bằng vector hướng chuẩn hóa nhân lực nhân 620 đơn vị/giây. Với lực 0 cho phép vector 0. Mô phỏng bước cố định 1/60 giây, vận tốc mỗi bước nhân exp(-1,7 × dt). Dừng khi mọi tốc độ dưới 5 hoặc sau 3 giây, đặt vận tốc về 0.
4. Mỗi bước cập nhật vị trí rồi xử lý từng cặp còn sống theo thứ tự ID ổn định. Tách đều phần chồng lấn, dùng xung va chạm theo pháp tuyến với hệ số đàn hồi 0,9 khi đang tiến lại gần. Nếu hai tâm trùng, dùng trục x làm pháp tuyến dự phòng. Sau mỗi bước loại đồng thời các chim có tâm cách tâm sân lớn hơn R. Chim đã rơi không va chạm nữa.
5. RESOLVING dài 1 giây. Nếu còn tối đa một người thì kết thúc ngay. Nếu còn nhiều người, cảnh báo bằng đường tròn nét đứt rồi giảm R đi 20, tối thiểu 100. Loại đồng thời người ngoài mép mới và xét thắng lại. Sau lượt 15 nếu vẫn còn nhiều người, ai gần tâm nhất thắng, hòa nếu nhiều người cùng cách mức nhỏ nhất dưới 0,01 đơn vị. Nếu chưa kết thúc, tăng lượt và xóa toàn bộ lệnh cũ.
6. Cân chỉnh hằng số sau khi chơi thử. Tập trung kiểm tra cú húc trực diện, tự trượt khỏi sân, va liên hoàn và khả năng chọn đứng yên. Gom tham số vào một nơi.

## 5. Giao tiếp WebSocket

Một endpoint /ws dùng JSON. Mỗi socket chỉ điều khiển một người, server gán danh tính. Ví dụ lệnh sau khi đã vào phòng

```json
{"type":"AIM","requestId":"r7","matchId":"m1","round":2,"dx":0.6,"dy":-0.8,"power":0.75}
```

| Chiều | type | Trường chính |
|---|---|---|
| Gửi | CREATE | name |
| Gửi | JOIN | code, name |
| Gửi | RESUME | code, resumeToken |
| Gửi | START, REMATCH, LEAVE | Không cần playerId |
| Gửi | AIM | matchId, round, dx, dy, power |
| Nhận riêng | WELCOME | code, playerId, resumeToken |
| Nhận riêng | ACK, ERROR | requestId, errorCode nếu lỗi, message |
| Cả phòng | STATE | seq, serverTime, code, hostId, matchId, phase, round, deadline, radius, players, winnerId, draw |
| Cả phòng | EFFECT | seq, kind, x, y, intensity |

- Mọi lệnh có requestId. STATE là snapshot đầy đủ, players gồm id, name, color, number, connected, alive, x, y, vx, vy. Thời gian theo epoch mili giây. seq tăng trong suốt đời phòng. Khi kết nối lại nhận ngay WELCOME và STATE mới. Client nội suy snapshot khi di chuyển ở tần suất gửi khoảng 20 Hz. Các pha tĩnh gửi khi thay đổi và mỗi giây để đồng bộ giờ. Client không tự quyết ai thắng.
- Chỉ nhận AIM đúng ván, lượt, pha và từ người còn sống. Từ chối số không hữu hạn, lực ngoài [0,1] và hướng 0 nếu có lực. Không đưa lệnh, hướng ngắm hay token vào broadcast. Kiểm tra quyền chủ phòng phía server. Trả lỗi dễ hiểu cho mã sai, phòng đầy, đang chơi, trùng tên, lệnh muộn. Không cho người mới vào giữa trận.
- Mã phòng 6 ký tự dễ đọc, kiểm tra trùng. Token ngẫu nhiên đủ mạnh lưu sessionStorage theo phòng, không đưa lên URL hoặc log. RESUME hợp lệ thay socket cũ, bỏ qua sự kiện đóng từ socket đã thay. Tự thử lại sau 1, 2, 4 giây trong thời gian giữ chỗ 15 giây. Ván vẫn chạy, người mất mạng giữ lệnh đã gửi và đứng yên ở lượt sau nếu chưa trở lại.
- Hết 15 giây hoặc chủ động rời thì loại khỏi trận và chuyển chủ cho người kết nối lâu nhất còn online. Nếu đang mô phỏng, xét thắng tại cuối pha để xử lý các cú trượt còn lại. Khi mọi người rời và hết thời gian giữ chỗ, hủy phòng cùng timer. Chơi lại xóa kết quả, vị trí, vận tốc và input cũ, giữ danh sách người còn kết nối.

## 6. Thứ tự triển khai

- [ ] Khởi tạo repo, chạy được cả hai phần, dựng sảnh và kết nối thật cho hai tab. Kiểm tra copy link, đổi chủ và quyền bắt đầu.
- [ ] Viết GameEngine cùng unit test trước khi nối vào scheduler. Dùng clock giả để test deadline và seed cố định để tái hiện lỗi.
- [ ] Nối luồng chơi từ ngắm đến kết quả và chơi lại. Hoàn thiện trải nghiệm chuột, đồng hồ, sprite, hiệu ứng và reconnect.
- [ ] Viết test tích hợp hai WebSocket thật. Chạy test backend, typecheck và build frontend, đóng gói bản LAN. Sửa lỗi phát hiện được rồi chạy lại.
- [ ] Tạo README.md bằng tiếng Việt có điều kiện môi trường, lệnh chạy Windows PowerShell và Linux, cách mời qua IP LAN, cách đổi cổng, giới hạn dữ liệu mất khi restart và hướng dẫn test hai tab. Không tự deploy lên server công ty.

## 7. Tiêu chí nghiệm thu

| Kịch bản | Kết quả cần thấy |
|---|---|
| A tạo, B vào bằng link, B thử START | Hai tab thấy nhau, chỉ A bắt đầu được |
| A ngắm hai lần, B không chọn | Lệnh cuối của A có hiệu lực, B chỉ di chuyển nếu bị đẩy, không lộ hướng trước hạn |
| Gửi lệnh lượt trước hoặc sai matchId sau rematch | Server từ chối, lượt mới không thay đổi |
| Hai chim rơi cùng bước hoặc cùng lần thu băng | Hai tab cùng báo hòa |
| Hai chim trùng tâm, va liên hoàn, đứng yên cả ván | Không phát sinh NaN, ván kết thúc chậm nhất sau lượt 15 |
| Reload sau 5 giây, sau đó thử mất mạng quá 15 giây | Lần đầu trở lại đúng người, lần sau mất chỗ và chuyển chủ nếu cần |
| Chơi lại 3 lần, mở thêm phòng khác | Không nhân đôi input, không lẫn dữ liệu giữa phòng |
| Hai tab đóng hẳn | Không còn phòng hoặc timer sau thời hạn giữ chỗ |

Nếu có trình duyệt tự động, kiểm tra ít nhất một ván bằng hai context độc lập và chụp màn hình sảnh, ngắm, kết quả. Nếu thiếu trình duyệt, vẫn chạy test socket thật và ghi rõ phần UI chưa xác minh. Trước khi kết thúc, báo những gì đã chạy, kết quả, lệnh khởi động ngắn nhất và phần còn thiếu. Không đánh dấu hoàn thành dựa trên mock.
