# ARLOX Online — Dağıtım ve Bakım Dokümantasyonu

Bu doküman, ARLOX Online sunucusunun ücretsiz hosting sağlayıcılarına (Koyeb Free veya Render Free) dağıtımını, ortam değişkenlerini ve bakım adımlarını açıklar.

## 1. Ücretsiz Plan Seçenekleri (Güncel Resmi Limitler)

| Özellik | Koyeb Free (Önerilen) | Render Free (Yedek / Kartsız) |
| :--- | :--- | :--- |
| **RAM / CPU** | `512 MB` / `0.1 vCPU` | `512 MB` / `0.1 CPU` |
| **Aylık Çıkış Trafiği** | `100 GB / ay` | `5 GB / ay` (aşımda ay sonuna kadar askıya alınır) |
| **Uyku (Spin-Down)** | `1 saat` inaktiflikte Deep Sleep | `15 dk` inaktiflikte spin-down |
| **Cold Start** | `1 – 5 sn` | `50 – 60 sn` |
| **WebSocket (`wss://`)** | Tam destek (aktif WS varken uyumaz) | Tam destek (gelen WS mesajı uyku sayacını sıfırlar) |
| **Kart Şartı** | Kayıtta doğrulama kartı isteyebilir (ücret çekilmez) | Kredi kartı gerekmez |

## 2. Üretim Ortam Değişkenleri

- `NODE_ENV=production`
- `HOST=0.0.0.0`
- `PORT=3001` (platform tarafından otomatik atanır; sunucu `process.env.PORT` değerini önceliklendirir)
- `TRUST_PROXY=true` (reverse proxy arkasında `x-forwarded-for` IP bazlı rate limit için şarttır)

## 3. Docker ile Yerel Doğrulama

```bash
docker build -t arlox-online-server .
docker run -p 3001:3001 -e TRUST_PROXY=true arlox-online-server
```

## 4. Sağlık ve Bakım Kontrolleri

- **Canlılık:** `GET /health` → HTTP `200`, `connections`, `activeRooms`, `uptimeSec`, `memoryMb`, `games`
- **Hazırlık:** `GET /ready` → Normalde HTTP `200`, kapanış (`SIGTERM`) sırasında HTTP `503`
- **Güvenlik:** `.env`, `node_modules/`, `backups/` ve `YEDEK*` klasörleri `.gitignore` ve `.dockerignore` ile hariç tutulmuştur.
