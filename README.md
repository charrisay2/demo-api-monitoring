# Demo API + Monitoring stack (Prometheus + Grafana + Alertmanager + Telegram)

Bài lab **Monitoring & Alerting**: một app Express tự công bố metrics (`prom-client`) → Prometheus thu thập → Grafana vẽ dashboard → Alertmanager gửi cảnh báo về **Telegram** khi có sự cố.

- Repo: https://github.com/charrisay2/demo-api-monitoring
- Grafana: http://103.57.222.117:3001 (user `admin`, mật khẩu đặt trong `/opt/monitoring/.env` trên VPS — **không** commit lên git)

## Kiến trúc

```
                     ┌──────────────────────────── VPS 103.57.222.117 ───────────────────────────┐
                     │                                                                           │
  Trình duyệt  ──────┼──► :3001  Grafana ──────────────┐                                       │
  (internet)         │       (dashboard Node Exporter   │ query PromQL                          │
                     │        Full + Explore)           ▼                                       │
                     │                          ┌──────────────┐   scrape 15s   ┌───────────────┐  │
                     │                          │  Prometheus  │◄───────────────│ node-exporter │  │
                     │                          │  :9090 (nội bộ)│◄──────────────│ :9100 (nội bộ)│  │
                     │                          └──────┬───────┘                └───────────────┘  │
                     │                                 │ alert (5 rule)                         │
                     │                                 ▼                                        │
                     │                          ┌──────────────┐   HTTPS   ┌─────────────────┐  │
                     │                          │ Alertmanager │──────────►│ api.telegram.org│  │
                     │                          │  :9093 (nội bộ)│          └────────┬────────┘  │
                     │                          └──────────────┘                   │           │
                     │                                                             ▼           │
                     │   ┌─────────────────────┐  PM2                    📱 Telegram (bot)      │
                     │   │  demo-api :5001     │◄──────── /metrics        @SafeHomeAI_Alert_Bot  │
                     │   │  Express + prom-client│                                  │           │
                     │   └─────────────────────┘                                  │           │
                     └────────────────────────────────────────────────────────────┼───────────┘
                                                                                  ▼
                                                                    Telegram của người dùng
                                                                    (FIRING / RESOLVED)
```

Chuỗi giá trị: **app tự công bố `/metrics` → Prometheus thu thập → Grafana trực quan hoá → Alertmanager cảnh báo Telegram.**

## Thành phần

| Service (Docker) | Image | Cổng | Bind | Vai trò |
|---|---|---|---|---|
| `prometheus` | `prom/prometheus:v2.53.0` | 9090 | `127.0.0.1` | Thu thập & lưu metrics, đánh giá alert rules |
| `node-exporter` | `prom/node-exporter:v1.8.1` | 9100 | `127.0.0.1` | Số liệu máy chủ: CPU, RAM, disk, network |
| `grafana` | `grafana/grafana:11.1.0` | 3001 → 3000 | `0.0.0.0` (có mật khẩu) | Dashboard + Explore |
| `alertmanager` | `prom/alertmanager:v0.27.0` | 9093 | `127.0.0.1` | Gom nhóm cảnh báo, gửi Telegram |
| `demo-api` (PM2, ngoài Docker) | Node 24 + Express 5 + prom-client 15 | 5001 | mọi interface nhưng **ufw chặn** | App demo tự công bố metrics |

> **Lưu ý cổng 5001:** VPS này đang chạy sẵn website MERN Shop (bài trước) dùng cổng 5000 qua Nginx nên `demo-api` chạy `PORT=5001`.
> Trên một VPS trắng, bỏ biến `PORT` đi là app về mặc định **5000** như bài hướng dẫn — chỉ cần sửa target trong `monitoring/prometheus/prometheus.yml` thành `host.docker.internal:5000`.

## Cấu trúc thư mục

```
demo-api-monitoring/
├── demo-api/                        # App Express tự công bố metrics
│   ├── metrics.js                   # prom-client: default metrics + Histogram + middleware + handler
│   ├── server.js                    # 3 route demo: /, /api/hello, /api/slow + /metrics
│   └── package.json                 # express ^5.3.0, prom-client ^15.1.3
├── monitoring/                      # Toàn bộ cấu hình dựng bằng Docker Compose (đặt tại /opt/monitoring)
│   ├── docker-compose.yml           # 4 service
│   ├── .env.example                 # mẫu mật khẩu Grafana (bản thật là .env, không commit)
│   ├── prometheus/
│   │   ├── prometheus.yml           # scrape node-exporter + demo-api, rule_files, alertmanagers
│   │   └── alert-rules.yml          # 5 quy tắc cảnh báo
│   └── alertmanager/
│       └── alertmanager.yml         # route + receiver Telegram (token/chat_id để trống)
└── docs/                            # Ảnh chụp kết quả (screenshots để nộp)
    ├── 01-grafana-node-exporter-full.png
    ├── 02-grafana-node-exporter-cpu-ram.png
    ├── 03-grafana-explore-request-rate.png
    ├── 04-grafana-explore-p95.png
    └── ... (ảnh Telegram FIRING/RESOLVED, Grafana lúc stress)
```

## 1. App `demo-api`

| Route | Mô tả |
|---|---|
| `GET /` | `Demo API đang chạy 🚀` |
| `GET /api/hello` | Trả lời ngay (vài ms) |
| `GET /api/slow` | Cố tình chậm ngẫu nhiên 100–1000 ms (để p95 có cái mà vẽ) |
| `GET /metrics` | Số liệu Prometheus — **chỉ Prometheus nội bộ gọi**, ufw không mở cổng này ra internet |

`metrics.js`:
- `client.collectDefaultMetrics()` → ~30 metric mặc định của process Node (`process_cpu_*`, `nodejs_eventloop_lag_*`, `nodejs_heap_*`, GC...).
- `Histogram http_request_duration_seconds{method, route, status}` với buckets `0.01, 0.05, 0.1, 0.3, 0.5, 1, 3` giây → tính được p95 theo từng route.
- Middleware bấm giờ từ lúc request đến → `res.on('finish')` → ghi nhận.

Chạy bằng PM2 (trên VPS):

```bash
cd ~/demo-api && npm install
PORT=5001 pm2 start server.js --name demo-api     # VPS trắng: bỏ PORT=5001
pm2 startup && pm2 save                           # tự chạy lại khi reboot
pm2 status
curl -s http://127.0.0.1:5001/metrics | head -20
```

## 2. Prometheus

`monitoring/prometheus/prometheus.yml`:
- `scrape_interval` / `evaluation_interval`: 15s
- `rule_files: alert-rules.yml`
- `alertmanagers: ['alertmanager:9093']`
- 2 job: `node-exporter` (`node-exporter:9100`) và `demo-api` (`host.docker.internal:5001` — `extra_hosts: host-gateway` trong compose để container gọi được app chạy ngoài Docker trên VPS).

PromQL dùng trong bài:

```promql
# 1) Số request/giây theo route
rate(http_request_duration_seconds_count[5m])

# 2) Độ trễ p95 theo từng route
histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))

# 3) RAM process Node đang dùng
process_resident_memory_bytes{job="demo-api"}
```

Kết quả thực đo (khi bắn traffic ~5 req/s mỗi route):

| route | request/s | p95 |
|---|---|---|
| `/api/hello` | ~5.4 | ~0.01 s |
| `/api/slow` | ~5.4 | ~0.95 s |

## 3. Alert rules (`monitoring/prometheus/alert-rules.yml`)

| Alert | Điều kiện | `for` | Severity | Ý nghĩa |
|---|---|---|---|---|
| `APIDown` | `up{job="demo-api"} == 0` | 1m | critical | App chết, `/metrics` không phản hồi |
| `NodeExporterDown` | `up{job="node-exporter"} == 0` | 1m | critical | Mất số liệu máy chủ |
| `HighCPU` | `100 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m]))*100 > 80` | 5m | warning | CPU > 80% liên tục 5 phút |
| `HighRAM` | `(1 - MemAvailable/MemTotal)*100 > 85` | 5m | warning | RAM > 85% liên tục 5 phút |
| `DiskAlmostFull` | `(1 - avail/size)*100 > 85` (mountpoint `/`) | 10m | warning | Ổ đĩa dùng > 85% |

Mỗi alert đều có `annotations.summary` + `description` kèm lệnh kiểm tra (actionable).

## 4. Alertmanager → Telegram

`monitoring/alertmanager/alertmanager.yml` (bản trong repo để token/chat_id trống; bản thật chỉ nằm trên VPS):

```yaml
route:
  receiver: telegram
  group_by: ['alertname']
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 3h
receivers:
  - name: telegram
    telegram_configs:
      - bot_token: '<BOT_TOKEN>'
        chat_id: <CHAT_ID>
        parse_mode: 'HTML'
        send_resolved: true
```

Tạo bot: Telegram → **@BotFather** → `/newbot` → lấy token → bấm Start/gửi 1 tin cho bot → lấy `chat_id`:

```bash
curl -s "https://api.telegram.org/bot<TOKEN>/getUpdates"   # tìm result[].message.chat.id
curl -s -X POST "https://api.telegram.org/bot<TOKEN>/sendMessage" \
  --data-urlencode chat_id=<CHAT_ID> --data-urlencode "text=Test"
```

Tin nhắn nhận được có dạng:

```
Alerts Firing:
Labels:
- alertname = APIDown
- instance = host.docker.internal:5001
- job = demo-api
- severity = critical
Annotations:
- description = Endpoint /metrics của app đã chết hơn 1 phút. Vào VPS chạy: pm2 status và pm2 logs demo-api
- summary = 🔴 API demo không phản hồi
```
…và khi khắc phục xong: `Alerts Resolved: ... APIDown ...` (nhờ `send_resolved: true`).

## 5. Grafana

1. Data source: `Connections → Data sources → Prometheus` → URL `http://prometheus:9090` (tên service trong mạng Docker, không phải localhost).
2. Dashboard: `Dashboards → New → Import` → nhập **1860** (Node Exporter Full) → chọn data source Prometheus → Import.
3. Explore: dán 2 PromQL ở mục 2 để xem request/s và p95.

## 6. Triển khai lại từ đầu (VPS trắng Ubuntu 24.04)

```bash
# 1) Node 20 + PM2
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs
sudo npm i -g pm2

# 2) Firewall: chỉ mở SSH và 3001 (Grafana)
sudo ufw allow OpenSSH && sudo ufw allow 3001/tcp && sudo ufw enable

# 3) demo-api
mkdir -p ~/demo-api && cd ~/demo-api && npm init -y && npm i express prom-client
# copy metrics.js + server.js vào đây
pm2 start server.js --name demo-api && pm2 startup && pm2 save

# 4) Docker + swap (VPS 1-2GB RAM nên thêm 1GB swap)
curl -fsSL https://get.docker.com | sudo sh
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo "/swapfile none swap sw 0 0" | sudo tee -a /etc/fstab

# 5) Monitoring stack
sudo mkdir -p /opt/monitoring && cd /opt/monitoring
# copy nội dung thư mục monitoring/ vào đây, tạo file .env: GRAFANA_ADMIN_PASSWORD=...
docker compose up -d
docker compose ps                       # cả 4 Up
curl -s localhost:9090/api/v1/targets | grep -o '"health":"[a-z]*"'   # 2 lần "up"
```

### Vài lưu ý thực tế khi dựng trên VPS này (Ubuntu 24.04, 1 vCPU, 2GB RAM, có sẵn ufw)

- **ufw chặn container gọi ra app trên host:** Prometheus báo `demo-api` **down** với lỗi `context deadline exceeded` dù `curl` từ VPS vẫn chạy. Nguyên nhân: container (mạng `172.18.0.0/16`) gọi `host.docker.internal:5001` bị INPUT của ufw chặn. Cách xử lý: mở đúng cổng đó cho dải mạng nội bộ Docker, **không** mở ra internet:

  ```bash
  sudo ufw allow from 172.16.0.0/12 to any port 5001 proto tcp comment 'Docker scrape demo-api'
  ```
- **Alertmanager không đọc được file cấu hình:** file `alertmanager.yml` để `chmod 600` (root) → container chạy user `nobody` báo `permission denied`. Đặt `chmod 644` (hoặc `chown 65534:65534`).
- **`group_interval: 5m`:** tin **RESOLVED** không gửi ngay khi hết sự cố mà gửi ở mốc gom nhóm kế tiếp (5 phút sau tin FIRING) — bình thường, đúng thiết kế chống spam của Alertmanager.
- **`HighCPU` cần stress đủ lâu:** vì `rate(...[5m])` + `for: 5m`, với `stress --timeout 420` (7 phút) như bài mẫu thì biểu thức chỉ đúng ~4 phút nên alert **không kịp cháy**. Trên VPS 1 vCPU đã chạy `stress --cpu 2 --timeout 660` (11 phút) → `HighCPU` FIRING lúc 00:50:36 (phút ~9.5), RESOLVED lúc 00:55:35 (phút ~14.4).
- **Stress phải chạy nền (`nohup ... &`)** nếu quay qua SSH: phiên SSH im lặng quá lâu có thể bị ngắt và kéo theo process con.
- VPS đang chạy sẵn Nginx (80/443) + MongoDB cho bài MERN trước, nên ufw còn mở 80/443/27017 (giới hạn IP) — không ảnh hưởng bài này; các cổng 5001/9090/9093/9100 đều **không** truy cập được từ internet.

## 7. Kết quả & ảnh chụp (`docs/`)

| Ảnh | Nội dung |
|---|---|
| `01-grafana-node-exporter-full.png` | Dashboard **Node Exporter Full** (import 1860) — CPU, RAM, disk, network realtime |
| `02-grafana-node-exporter-cpu-ram.png` | Bảng CPU/Memory chi tiết |
| `03-grafana-explore-request-rate.png` | Explore: `rate(http_request_duration_seconds_count[5m])` — ~5.4 req/s cho `/api/hello` và `/api/slow` |
| `04-grafana-explore-p95.png` | Explore: p95 theo route — `/api/slow` ~1s, `/api/hello` ~0s |
| `05-telegram-firing-apidown.png` | Telegram nhận **FIRING APIDown** sau `pm2 stop demo-api` |
| `06-telegram-resolved-apidown.png` | Telegram nhận **RESOLVED APIDown** sau `pm2 start demo-api` |
| `07-grafana-cpu-stress.png` | Dashboard lúc `stress` — CPU vọt 100% |
| `08-telegram-highcpu.png` | Telegram nhận **FIRING HighCPU** khi stress |
| `09-telegram-highcpu-resolved.png` | Telegram nhận **RESOLVED HighCPU** sau khi hết stress |
| `10-reboot-all-recovered.png` | Sau `reboot` (~40s): web SSH kết nối lại, `pm2 status` 2 app online, `docker ps` 4 container Up, 2 target `up` |

## 8. Diễn tập sự cố (fire drill) — kết quả thực tế

**Diễn tập 1 — API chết** (`pm2 stop demo-api` → chờ → `pm2 start demo-api`):

| Mốc | Thời gian |
|---|---|
| `pm2 stop demo-api` | 00:22:15 |
| Prometheus phát hiện `up{job="demo-api"} == 0` (pending) | 00:22:34 |
| Alert chuyển **firing** (sau `for: 1m`) | ~00:23:35 |
| 📱 Telegram nhận **FIRING APIDown** (`group_wait: 30s`) | **00:24:06** (~1m51s sau khi stop) |
| `pm2 start demo-api` | 00:24:46 |
| Prometheus thấy target `up` trở lại, alert resolved | ~00:25:05 |
| 📱 Telegram nhận **RESOLVED APIDown** (mốc `group_interval: 5m`) | **00:29:07** |

**Diễn tập 2 — CPU quá tải** (`nohup stress --cpu 2 --timeout 660 &`):

| Mốc | Thời gian |
|---|---|
| Bắt đầu stress, CPU ~100% | 00:41:09 |
| `HighCPU` bắt đầu pending (CPU 5m > 80%) | ~00:45:20 |
| 📱 Telegram nhận **FIRING HighCPU** (sau `for: 5m` + `group_wait`) | **00:50:36** (~9m27s sau khi stress) |
| `stress` tự dừng (hết 660s) | 00:52:10 |
| Alert resolved (CPU 5m tụt dưới 80%) | ~00:54:15 |
| 📱 Telegram nhận **RESOLVED HighCPU** (mốc `group_interval: 5m`) | **00:55:35** |

**Độ bền:** `reboot` VPS → sau ~40s SSH lại được → `pm2 status` thấy `demo-api` + `mern-api` online (nhờ `pm2 startup` + `pm2 save`), `docker ps` thấy đủ 4 container Up (nhờ `restart: unless-stopped` + Docker enable), Prometheus thấy lại 2 target `up`, Grafana vẫn vào bình thường.

## 9. Video demo

Video `demo-monitoring.mp4` (đính kèm khi nộp) gồm:

1. Hệ thống đang chạy: `pm2 status`, `/metrics`, `docker ps`, 2 target `up`.
2. Diễn tập 1: `pm2 stop demo-api` → Telegram **FIRING APIDown** → `pm2 start demo-api` → Telegram **RESOLVED APIDown**.
3. Diễn tập 2: `stress --cpu 2 --timeout 660` → Grafana CPU vọt 100% (tua nhanh) → Telegram **FIRING HighCPU** → Telegram **RESOLVED HighCPU**.
4. `reboot` VPS → kết nối lại → `pm2 status`, `docker ps`, 2 target `up` → mọi thứ tự sống lại.

## 10. Bảo mật

- Không commit `.env`, token bot Telegram hay mật khẩu Grafana — file thật chỉ nằm trên VPS (`/opt/monitoring/.env`, `/opt/monitoring/alertmanager/alertmanager.yml`, quyền `600`/`644`).
- `node-exporter`, `prometheus`, `alertmanager` chỉ bind `127.0.0.1`; `demo-api` và `/metrics` không mở qua ufw.
- Chỉ Grafana (`3001`) mở ra internet và có trang đăng nhập riêng.
