# Module "Chấm công Zalo & WhatsApp" (`attendance`)

Tài liệu kỹ thuật phục vụ vận hành và bảo trì module **Chấm công Zalo & WhatsApp** (route `/attendance`, module key `attendance`). Module tổng hợp dữ liệu trực tiếp từ `zalo_records` và `wa_records` (không nhân bản dữ liệu), chuẩn hoá tên địa điểm theo toạ độ, xác định Tỉnh/Thành phố và xuất báo cáo Excel phục vụ đối chiếu chấm công thực tế.

> Phân quyền mặc định: chỉ `admin` xem/sửa được. Cấp thêm quyền xem (`can_view`) hoặc sửa (`can_edit`) cho vai trò/người dùng khác tại trang **Phân quyền**.

---

## 1. Tổng quan & Kiến trúc luồng dữ liệu

```text
Group Zalo (ZALO_CAPTURE_GROUPS — gồm 2 group CHECK IN - ST & các group công ty)
   │  sự kiện message (zca-js, 1 listener duy nhất)
   ▼
/home/zalo-personal-bot/src/capture/zalo-capture.js (nhánh bắt tin thụ động)
   ├─ chat.location.new ──▶ record_type = "vitri" (lat, lng, không qua LLM)
   ├─ tin chữ qua LLM (9Router) ──▶ "checkin" | "checkout" | "thongbao"
   └─ tên cửa hàng đi kèm vị trí (±15 phút) ──▶ NAME_TEXT ("thongbao") / pendingNames
   ▼  ghi JSON kèm msg_at (từ data.ts)
/home/zalo-personal-bot/zalo-outbox/*.json
   │  gf-zalo-relay.timer (1 phút/lần) → /usr/local/sbin/gf-zalo-relay.py
   ▼  POST + X-Bot-Secret (.env.zalo)
POST /api/zalo-records/ingest  ──▶  bảng zalo_records (idempotent theo msg_id)
                                         │
wa_records (WhatsApp / Hermes) ──────────┴──▶ UNION ALL trong attendance.py
                                                    │
   ┌────────────────────────────────────────────────┴────────────────────┐
   ▼                                                                     ▼
Giao diện Web /attendance                                   Xuất Excel /api/attendance/export.xlsx
(4 tab: Tổng hợp · Chi tiết · Gán mã NV · Địa điểm chuẩn)   (Sheet ChamCong đã gộp + Sheet SuKien gốc)
```

---

## 2. Cơ sở dữ liệu & Migrations

Module không tạo bảng sự kiện riêng mà đọc `UNION ALL` từ 2 bảng nguồn và join với 3 bảng phụ trợ:

| Bảng | Vai trò | Khoá chính / Lưu ý |
|---|---|---|
| `zalo_records` | Nguồn dữ liệu Zalo (`sender_id` làm `sender_key`) | `id`; `msg_id UNIQUE`; migration `backend/migrations/20261119_zalo_records.sql` |
| `wa_records` | Nguồn dữ liệu WhatsApp (`COALESCE(NULLIF(sender_phone, ''), sender_name)` làm `sender_key`) | `id`; cùng tập cột chuẩn với `zalo_records` |
| `employees` | Bảng nhân viên chuẩn của hệ thống | `employee_code`, `full_name`, `department` |
| `attendance_identities` | Ánh xạ tài khoản gửi `(source, sender_key) → employee_code` | PK `(source, sender_key)`; `origin` (`auto` / `manual`) |
| `attendance_visit_notes` | Ghi đè tên cửa hàng sửa tay cho lượt ghé (tab Tổng hợp) | PK `(source, record_id)` theo bản ghi đầu lượt |
| `attendance_locations` | Danh mục địa điểm chuẩn & toạ độ cố định | `id`, `name`, `address`, `lat`, `lng`, `radius_m` (20–5000m, mặc định 200m), `aliases`; migration `backend/migrations/20261130_attendance_locations.sql` |

---

## 3. Logic nghiệp vụ hiện hành

### 3.1. Thời gian & Lọc cơ bản
- **Mốc thời gian**: `COALESCE(msg_at, created_at)` (giờ gửi tin gốc phía Zalo khi có, lùi về giờ ingest khi thiếu). Ngày tính theo múi giờ **`Asia/Ho_Chi_Minh`**.
- **Loại trừ huỷ**: Mọi bản ghi có `status = 'huy'` bị loại khỏi tab Tổng hợp, bước ghép tên địa điểm từ `thongbao` và Sheet `ChamCong` khi xuất Excel (vẫn hiển thị ở Sheet `SuKien` và chi tiết sự kiện nếu không lọc bỏ).
- **Bộ lọc chung**: `source` (`zalo` | `whatsapp`), `group_name`, `q` (tìm theo `sender_name`, `title`, `content`, `place`, `employee_name`, `employee_code`), `date_from`, `date_to`, `types` (`datlich,checkin,baocao,checkout,thongbao,vitri`), phân trang tối đa `MAX_PAGE_SIZE = 100`.

### 3.2. Ghép tên cửa hàng & So khớp Địa điểm chuẩn
1. **Ghép tên từ tin chữ đi kèm (`_pair_vitri_places`)**:
   - Tin `vitri` của Zalo gốc chỉ có toạ độ, nhân viên thường nhắn kèm 1 tin ngắn tên cửa hàng ngay trước/sau đó (bot ghi thành `thongbao`).
   - Với `vitri` chưa có `place`, tìm tin `thongbao` (`status <> 'huy'`) gần nhất của cùng `(ngày VN, nguồn, group, người gửi)` trong **`NAME_PAIR_MINUTES = 15`** phút để gán vào `place`.
2. **So khớp Địa điểm chuẩn (`_match_location` & `_apply_locations_to_events`)**:
   - Tính khoảng cách Haversine (`_dist_m`) tới các điểm trong `attendance_locations` (lọc nhanh bounding-box `±0.05°`).
   - Chọn điểm có `d <= radius_m` và `d` nhỏ nhất; gán `matched_location_id`, `matched_location_name`, `matched_location_address`, `matched_distance_m` và cập nhật `place = loc["name"]`.
   - Lưu `raw_place` trước khi ghi đè; **tuyệt đối không ghi đè `content`** để luôn giữ nguyên văn tin nhắn gốc của nhân viên.
   - **Lan truyền trong 5 phút (`EXPORT_MERGE_MINUTES = 5`)**: Nếu một tin `checkin`/`checkout` không có toạ độ nhưng đi kèm `vitri` trong `<= 5` phút, tin đó được kế thừa `province`, tên địa điểm chuẩn (hoặc toạ độ của `vitri` để giải nghĩa viết tắt).
3. **Thứ tự ưu tiên cột `Địa điểm`**:
   - Ở Chi tiết sự kiện / Xuất Excel: `Điểm chuẩn theo toạ độ (attendance_locations)` → `Tên đã mở rộng viết tắt` → `Tên trích gốc`.
   - Ở Tổng hợp lượt ghé: `Tên sửa tay (attendance_visit_notes)` → `Điểm chuẩn theo toạ độ` → `Tên mở rộng viết tắt từ các tin trong lượt / tin thongbao ±15 phút`.

### 3.3. Chuẩn hoá viết tắt & Suy ra Tỉnh/Thành phố (`backend/app/core/attendance_geo.py`)
Chạy thuần Python (~0.05 ms/bản ghi, không phụ thuộc API ngoài):
- **`expand_place_abbreviations(text, lat=None, lng=None)`**:
  - Mở rộng tiền tố chuỗi: `CM` → `Co.opmart`, `BHX` → `Bách Hoá Xanh`, `CF` → `Co.op Food`, `Xtra` → `Co.opXtra`, `MM` → `MM Mega Market`, `WM` → `WinMart`, `W+` / `Win+` → `WinMart+`, `Tops` → `Tops Market`, `Go` → `GO!`, `VP` (đứng riêng) → `Văn phòng`, `Q1..Q12` → `Quận 1..12`.
  - Mở rộng mã đơn nghĩa: `BMT` → `Buôn Ma Thuột`, `HCM`/`TPHCM` → `TP. Hồ Chí Minh`, `HN` → `Hà Nội`, `HP` → `Hải Phòng`, `CT` → `Cần Thơ`, `VT` → `Vũng Tàu`, `NT` → `Nha Trang`, `LX` → `Long Xuyên`, `GL` → `Gia Lai`, `KH` → `Khánh Hoà`, `PY` → `Phú Yên`, `BRVT` → `Bà Rịa - Vũng Tàu`.
  - Giải nghĩa mã đa nghĩa bằng khoảng cách tới `(lat, lng)` (`MAX_DISAMBIG_DIST_M = 120 km`): `ĐN` (`Đà Nẵng` / `Đồng Nai` / `Đắk Nông`), `QN` (`Quảng Ngãi` / `Quy Nhơn` / `Quảng Ninh` / `Quảng Nam`), `LB` (`Long Biên` / `Long Bình`), `BD` (`Bình Dương` / `Bình Định`), `BT` (`Bình Thuận` / `Bến Tre` / `Bình Tân`), `ĐL` (`Đà Lạt` / `Đắk Lắk`), `TB` (`Thái Bình` / `Tân Bình`), `PT` (`Phan Thiết` / `Phú Thọ`), `BL` (`Bạc Liêu` / `Bảo Lộc`), `TD`/`TĐ` (`Thủ Đức`), `LA`/`TG`/`AG`/`KG`/`ĐT`/`NA`/`TH`.
  - Các mã 2 chữ cái dễ trùng từ tiếng Việt (`la`, `th`, `na`, `td`, `dt`, `bt`, `tb`, `bl`, `pt`) được bảo vệ: chỉ chuyển chữ không dấu và không thay trong câu văn dài không mở đầu bằng tên chuỗi siêu thị.
- **`detect_province(lat, lng)`**:
  - So khoảng cách tới bảng `PROVINCE_ANCHORS` (63 tỉnh/thành Việt Nam kèm các điểm neo đô thị/giáp ranh quanh TP.HCM, Hà Nội, Đồng Nai, Bình Dương, Tiền Giang, BR-VT, Khánh Hoà, Lâm Đồng, Bình Thuận, Quảng Ninh, An Giang, Kiên Giang).
  - Ngoài khung VN hoặc cách điểm neo gần nhất `> 120 km` (`MAX_PROVINCE_DIST_M`) trả về `""`.

### 3.4. Gộp sự kiện khi xuất Excel (`_merge_export_events`)
Áp dụng cho Sheet 1 `ChamCong` (tối đa `EXPORT_LIMIT = 10000` bản ghi nguồn):
1. Nhóm theo `(ngày VN, nguồn, group, sender_key)`, sắp xếp theo `(created_at, id)`.
2. **Khử trùng vị trí bấm đúp**: 2 `vitri` liên tiếp cách nhau `<= 60s` (`EXPORT_DUP_VITRI_SECONDS`) và `<= 50m` (`EXPORT_DUP_VITRI_METERS`) → gộp làm 1 (khác điểm `> 50m` vẫn giữ riêng).
3. **Gộp tin chữ nối tiếp**: 2 tin `checkin` (hoặc 2 `checkout`) liên tiếp trong `<= 60s` (`EXPORT_FOLLOWUP_TEXT_SECONDS`) → gộp nội dung bằng `" | "` (vd sửa lỗi chính tả).
4. **Ghép 1-1 gần nhất**:
   - *Ưu tiên 1*: `vitri` ↔ `checkin`/`checkout` trong `<= 5 phút` (`EXPORT_MERGE_MINUTES`). Dòng xuất mang loại `Check-in`/`Check-out`, giờ `min(vitri, text)`, `Nội dung` = tin gốc, `Địa điểm` = điểm chuẩn / tên đã mở rộng, giữ `Toạ độ` + `Link bản đồ`.
   - *Ưu tiên 2*: `vitri` còn lại ↔ `thongbao` trong `<= 15 phút` (`NAME_PAIR_MINUTES`). Dòng xuất mang loại `Vị trí`, giờ `min(vitri, text)`, `Nội dung` = tên gốc user nhắn, `Địa điểm` = điểm chuẩn / tên đã mở rộng.
   - *Đứng một mình*: `vitri` không có tin chữ đi kèm giữ cột `Nội dung` trống (hoặc `raw_place` nếu có), cột `Địa điểm` vẫn hiện tên địa điểm chuẩn nếu khớp toạ độ.

### 3.5. Gộp lượt ghé cho tab Tổng hợp (`_fetch_visits`)
- Gộp các tín hiệu `checkin`/`checkout`/`vitri` (`status <> 'huy'`) theo `(ngày VN, nguồn, group, sender_key)`.
- Tách lượt mới khi khoảng cách thời gian `> 45 phút` (`VISIT_GAP_MINUTES = 45`) **hoặc** tín hiệu `vitri` mới cách điểm `vitri` gần nhất trong lượt `> 200m` (`VISIT_SPLIT_METERS = 200`).

---

## 4. API Backend (`/api/attendance`)

Tất cả endpoint yêu cầu header xác thực phiên `X-User-*` (quyền xem `attendance`; các thao tác ghi yêu cầu `admin` hoặc `can_edit`).

> **Lưu ý route ordering trong FastAPI**: các route tĩnh `/locations/template.xlsx` và `/locations/import` phải khai báo **trước** `/locations/{location_id}`.

| Method & Path | Quyền | Mô tả |
|---|---|---|
| `GET /api/attendance/groups` | View | Danh sách group theo nguồn + số bản ghi |
| `GET /api/attendance/events` | View | Danh sách sự kiện phẳng (phân trang, kèm `place` chuẩn hoá & `province`) |
| `GET /api/attendance/summary` | View | Tổng hợp theo lượt ghé (`VISIT_GAP_MINUTES=45`, `VISIT_SPLIT_METERS=200`) |
| `GET /api/attendance/visit-events` | View | Danh sách dạng box lượt ghé kèm các tín hiệu gốc bên trong |
| `GET /api/attendance/identities` | View | Danh sách người gửi + nhân viên khớp + gợi ý 1 chạm |
| `PUT /api/attendance/identities` | Edit | Gán hoặc xoá ánh xạ `(source, sender_key) -> employee_code` |
| `PUT /api/attendance/visit-place` | Edit | Bổ sung / sửa / xoá tên cửa hàng cho 1 lượt ghé |
| `GET /api/attendance/locations` | View | Danh sách địa điểm chuẩn (`matched_records`) + Top 50 cụm toạ độ hay gặp (`CLUSTER_RADIUS_M=150`, kèm `province`, `suggested_name`, `sample_texts`) |
| `POST /api/attendance/locations` | Edit | Thêm địa điểm chuẩn mới (`name`, `address`, `lat`, `lng`, `radius_m`, `aliases`) |
| `GET /api/attendance/locations/template.xlsx` | View | Tải file Excel mẫu `mau-dia-diem-chuan.xlsx` |
| `POST /api/attendance/locations/import` | Edit | Import hàng loạt địa điểm chuẩn từ `.xlsx` (upsert theo `LOWER(TRIM(name))`) |
| `PUT /api/attendance/locations/{location_id}` | Edit | Cập nhật địa điểm chuẩn |
| `DELETE /api/attendance/locations/{location_id}` | Edit | Xoá địa điểm chuẩn |
| `GET /api/attendance/export.xlsx` | View | Xuất Excel theo bộ lọc hiện tại (`cham-cong-<from>-<to>.xlsx`) |

---

## 5. Cấu trúc file Xuất Excel

Tên file: `cham-cong-<date_from>-<date_to>.xlsx` (tối đa `10.000` sự kiện nguồn).

- **Sheet 1 — `ChamCong`** (10 cột `A..J`, AutoFilter `A4:J...`, Freeze Panes `A5`):
  `Ngày` | `Giờ` | `Nhân viên` | `Mã NV` | `Loại` | `Nội dung` | `Địa điểm` | `Tỉnh / Thành phố` | `Toạ độ` *(hyperlink)* | `Link bản đồ` *(hyperlink)*
- **Sheet 2 — `SuKien`** (9 cột `A..I`, toàn bộ tin gốc chưa gộp để đối chiếu):
  `Thời gian` | `Nhân viên` | `Mã NV` | `Loại` | `Tiêu đề / Nội dung` | `Địa điểm` | `Tỉnh / Thành phố` | `Toạ độ` *(hyperlink)* | `Trạng thái`

---

## 6. Giao diện Frontend (`/attendance`)

Trang [Attendance.jsx](file:///home/goldenfarmict/frontend/src/pages/Attendance.jsx) gồm 4 tab:
1. **Tổng hợp chấm công (`summary`)**: Bảng (desktop) / thẻ (mobile) theo từng lượt ghé, hiển thị địa điểm + tỉnh thành, sửa tên cửa hàng trực tiếp qua nút bút chì.
2. **Chi tiết sự kiện (`events`, mặc định)**: Thẻ từng sự kiện phẳng theo giờ, hiển thị tên địa điểm chuẩn, khoảng cách khớp `(Nm)`, tỉnh/thành phố, toạ độ link Google Maps.
3. **Gán mã NV (`mapping`)**: Gán tài khoản Zalo/WhatsApp vào mã nhân viên chuẩn (1 chạm từ gợi ý hoặc tìm từ `employees`).
4. **Địa điểm chuẩn (`locations`)**:
   - Form thêm/sửa địa điểm chuẩn (hỗ trợ dán trực tiếp chuỗi `"lat, lng"` từ Google Maps).
   - Nút **Tải mẫu Excel** và **Import .xlsx** hàng loạt.
   - **Danh mục đã lưu**: xem số lượt khớp, sửa/xoá.
   - **Cụm toạ độ hay gặp chưa đặt tên (Top 50)**: hiện toạ độ, badge tỉnh thành, số lượt, chip gợi ý đã mở rộng viết tắt và nút **Lưu điểm chuẩn** 1 chạm.

---

## 7. Bản đồ mã nguồn & File liên quan

- **Backend**:
  - [attendance.py](file:///home/goldenfarmict/backend/app/routers/attendance.py) — router chính của module
  - [attendance_geo.py](file:///home/goldenfarmict/backend/app/core/attendance_geo.py) — chuẩn hoá viết tắt & suy ra Tỉnh/Thành phố từ toạ độ
  - [zalo_records.py](file:///home/goldenfarmict/backend/app/routers/zalo_records.py) — ingest & đọc/sửa trạng thái `zalo_records`
  - [auth.py](file:///home/goldenfarmict/backend/app/routers/auth.py) & [main.py](file:///home/goldenfarmict/backend/main.py) — đăng ký quyền module `attendance` & router
  - Migrations: [20261119_zalo_records.sql](file:///home/goldenfarmict/backend/migrations/20261119_zalo_records.sql), [20261130_attendance_locations.sql](file:///home/goldenfarmict/backend/migrations/20261130_attendance_locations.sql)
- **Frontend**:
  - [Attendance.jsx](file:///home/goldenfarmict/frontend/src/pages/Attendance.jsx) & [Attendance.css](file:///home/goldenfarmict/frontend/src/pages/Attendance.css)
  - [api.js](file:///home/goldenfarmict/frontend/src/services/api.js) — các hàm `getAttendance*`, `create/update/deleteAttendanceLocation`, `importAttendanceLocationsXLSX`, `downloadAttendanceLocationsTemplate`, `exportAttendanceXLSX`
  - [App.jsx](file:///home/goldenfarmict/frontend/src/App.jsx) & [Layout.jsx](file:///home/goldenfarmict/frontend/src/components/Layout.jsx) — route `/attendance` & menu
- **Bot & Relay Zalo**:
  - `/home/zalo-personal-bot/src/capture/zalo-capture.js` — nhánh bắt tin thụ động trên bot Zalo
  - [gf-zalo-relay.py](file:///home/goldenfarmict/tools/zalo-relay/gf-zalo-relay.py) — bản nguồn của `/usr/local/sbin/gf-zalo-relay.py`
  - Tài liệu nguồn Zalo: [README-zalo-recorder.md](file:///home/goldenfarmict/docs/README-zalo-recorder.md), [zalo_ingest_contract.md](file:///home/goldenfarmict/docs/zalo_ingest_contract.md)

---

## 8. Hướng dẫn vận hành & Bảo trì (Maintenance Runbook)

### 8.1. Khi sửa code Backend (`attendance.py`, `attendance_geo.py`)
`backend/Dockerfile` chạy `uvicorn` production **không bật `--reload`**, nên sau khi sửa file Python cần restart container:
```bash
python3 -m py_compile /home/goldenfarmict/backend/app/core/attendance_geo.py /home/goldenfarmict/backend/app/routers/attendance.py
docker restart goldenfarm-backend
docker exec goldenfarm-backend python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8000/api/health').read().decode())"
```
*(Nếu thêm migration `.sql` mới, chạy nạp trực tiếp vào `goldenfarm-postgres` qua `psql` vì app không chạy migration runner tự động.)*

### 8.2. Khi sửa code Frontend (`Attendance.jsx`, `Attendance.css`, `api.js`)
Dùng `--no-deps` để chỉ build lại container `frontend` (tránh rebuild lại image `backend` mất ~3 phút):
```bash
docker compose -f /home/goldenfarmict/docker-compose.yml up -d --build --no-deps frontend
```

### 8.3. Bổ sung viết tắt hoặc điểm neo Tỉnh/Thành phố
- Thêm chuỗi siêu thị mới: sửa `_CHAIN_RULES` trong [attendance_geo.py](file:///home/goldenfarmict/backend/app/core/attendance_geo.py).
- Thêm viết tắt đơn nghĩa / đa nghĩa theo toạ độ: sửa `_UNAMBIGUOUS_TOKENS` hoặc `_AMBIGUOUS_COORDS` trong [attendance_geo.py](file:///home/goldenfarmict/backend/app/core/attendance_geo.py).
- Thêm điểm neo tỉnh/quận giáp ranh: thêm tuple `(tên_tỉnh, lat, lng)` vào `PROVINCE_ANCHORS`.

### 8.4. Kiểm tra Relay & Outbox Zalo
- Systemd: `gf-zalo-relay.timer` (mỗi 1 phút) kích hoạt `gf-zalo-relay.service`.
- Log: `/var/log/gf-zalo-relay.log` (tự xoay ở ~5 MB + logrotate trong `/etc/logrotate.d/gf-hermes`).
- Trạng thái retry: `/var/lib/gf-zalo-relay/state.json` (quá 10 lần lỗi chuyển vào `/home/zalo-personal-bot/zalo-outbox/failed/`).
- Cấu hình webhook cảnh báo dùng chung với WhatsApp: `/etc/gf-wa-relay-alert.conf` (`WEBHOOK_URL`, `CHAT_ID`).
- Nếu cần đồng bộ thay đổi từ [gf-zalo-relay.py](file:///home/goldenfarmict/tools/zalo-relay/gf-zalo-relay.py) ra bản chạy thật: `cp /home/goldenfarmict/tools/zalo-relay/gf-zalo-relay.py /usr/local/sbin/gf-zalo-relay.py`.

---

## 9. Lịch sử thay đổi & Lộ trình tiếp theo

- **2026-11-20**: Ra mắt module `attendance`, ánh xạ mã nhân viên (`attendance_identities`), gộp lượt ghé (`attendance_visit_notes`), backfill `msg_at`.
- **2026-11-30**:
  - Tách lượt ghé khi vị trí di chuyển `> 200m`; ghép tên cửa hàng từ tin `thongbao` đi kèm (±15 phút).
  - Chuyển Sheet `ChamCong` thành danh sách sự kiện phẳng theo giờ (bỏ IN/OUT) và gộp cặp `vitri` + nội dung check-in/out/địa điểm đi kèm thành 1 dòng.
  - Thêm bảng `attendance_locations` + tab **Địa điểm chuẩn** (CRUD, import/mẫu Excel, gom Top 50 cụm toạ độ hay gặp).
  - Thêm `attendance_geo.py`: chuẩn hoá viết tắt chuỗi siêu thị/tỉnh thành theo toạ độ và bổ sung cột `Tỉnh / Thành phố` cho Web & Excel.
- **Lộ trình tiếp theo**:
  1. Gắn ID/mã nhân viên chuẩn ngay từ khâu capture/ingest để `attendance_identities` chỉ còn là lớp dự phòng.
  2. Gắn cảnh báo ⚠ khi tên cửa hàng nhân viên khai báo lệch xa toạ độ điểm chuẩn tương ứng.
  3. Điền `WEBHOOK_URL` trong `/etc/gf-wa-relay-alert.conf` để nhận cảnh báo tức thì nếu có file kẹt trong `failed/`.

## Logic lọc chuẩn — GPS | Zalo | WhatsApp tách riêng (OTA 1.0.140, 2026-12-16)

- Ba nguồn tách riêng tuyệt đối, mỗi lần lọc chỉ một nguồn (API
  source=gps|zalo|whatsapp; rỗng = zalo; nguồn gộp bị 400). GPS lấy từ
  gps_attendance + gps_pings; Zalo từ zalo_records; WhatsApp từ wa_records.
  Trước đây UNION gộp GPS (src "app") vào bảng Zalo/WhatsApp khi không gửi
  source — đã chặn ở tầng API (_source_clause), không chỉ ẩn frontend.
- Thứ tự lọc UI: Nguồn → Phòng ban → User → Group (chỉ Zalo/WhatsApp) →
  Từ/Đến ngày → Loại (check-in/check-out/vị trí) → Địa điểm → Tìm nội
  dung → Xoá lọc. Chọn phòng ban thì danh sách user chỉ còn người thuộc
  phòng đó (GET /api/attendance/filter-options); đổi nguồn/phòng ban reset
  user/group không còn hợp lệ. User chưa gán mã NV/phòng ban nằm ở nhóm
  "Chưa gán phòng ban" để không mất dữ liệu.
- Bảng, tổng lượt, KPI (nhân viên/check-in/check-out/vị trí hoặc ping GPS)
  và Xuất .xlsx dùng chung một bộ lọc; file xuất có cột Nguồn và ghi rõ
  phạm vi lọc. Ngày bắt đầu > ngày kết thúc bị chặn cả frontend lẫn API.
- Đối chiếu 16/12/2026: Zalo 136 lượt (trước 138 gồm 2 GPS lẫn), WhatsApp
  0 lượt, GPS riêng 2 phiên (admin 14:34, NV 10293 15:24).

## Bảng công / Phân ca / Cài đặt chấm công (OTA 1.0.141, 2026-12-16)

- Module backend `backend/app/routers/attendance_work.py` (prefix
  `/api/attendance/work`), chỉ ĐỌC sự kiện thô từng nguồn; không sửa luồng
  GPS check-in/out/ping, địa điểm chuẩn hay tách nguồn GPS/Zalo/WhatsApp.
- Bảng `att_*`: att_shifts (ca), att_settings (OT/quy tắc/lịch, key main),
  att_holidays, att_shift_assignments (phòng ban/khối/nhân viên),
  att_shift_roster (xoay ca theo ngày), att_daily (snapshot + override),
  att_daily_history (lịch sử sửa). Migration idempotent trong
  ensure_work_tables(), chạy lúc backend startup.
- Seed mặc định: HC 08:00–17:00 nghỉ trưa 12:00–13:00 (Văn phòng);
  CA1 06:00–14:00, CA2 14:00–22:00, CA3 22:00–06:00 qua ngày (Xưởng),
  nghỉ 30p trừ giờ làm; punch window check-in sớm 60p / check-out muộn
  240p; OT auto, ngưỡng 30p, làm tròn xuống block 15p, hệ số
  thường 1.5 / nghỉ tuần 2.0 / lễ 3.0 / phụ cấp đêm +0.3 (22:00–06:00);
  lịch Văn phòng T2–T6 + sáng T7, Xưởng T2–T7. KHÔNG tự gán ca cho NV.
- Phân ca ưu tiên: roster theo ngày > ca nhân viên (effective_from/to) >
  ca phòng ban > ca khối (dept_blocks trong settings). Maintain tại
  /attendance → tab Phân ca; ca/OT/lịch/lễ tại tab Cài đặt chấm công.
- Engine build_daily(): 1 dòng/NV/ngày công, First-in/Last-out, ca đêm
  ghép check-out rạng sáng về work_date hôm trước theo punch window;
  tính trễ/sớm (sau dung sai), giờ làm trừ nghỉ, OT tách
  thường/cuối tuần/lễ/đêm, số công 1.0/0.5/0 theo ngưỡng ca, trạng thái
  Đủ công/Đi trễ/Về sớm/Thiếu Check-in/Thiếu Check-out/Vắng/Ngày nghỉ-Lễ/
  Chưa gán ca. Nút Tính lại công lưu snapshot att_daily, giữ override.
- Điều chỉnh thủ công (giờ vào/ra, đổi ca, duyệt OT) bắt buộc lý do, lưu
  updated_by/at + att_daily_history. Quyền sửa: admin/attendance.can_edit.
- Xuất .xlsx 2 mẫu tại tab Tổng hợp chấm công: bảng công chi tiết ngày +
  tổng hợp tháng (cột 01→31, tổng công/OT theo hệ số/trễ/sớm).
