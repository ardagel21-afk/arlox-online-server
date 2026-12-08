# ARLOX Online Server

ARLOX Online; farklı gerçek zamanlı ve sıra tabanlı oyunların çevrim içi çok oyunculu özelliklerini kullanabilmesi için geliştirilmiş, oyunlardan bağımsız, modüler ve yeniden kullanılabilir Node.js WebSocket sunucu çekirdeğidir.

## Özellikler

- **Oyun Bağımsız Çekirdek (`arlox-core`):** Oda, oyuncu oturumu, güvenlik ve ağ katmanı oyun mantığından tamamen ayrılmıştır.
- **Eklenti Tabanlı `GameModule` Sistemi:** `realtime-relay`, `realtime-authoritative` (tick destekli) ve `turn-based` oyunları tek çekirdekte çalıştırır; modül hataları izole edilir.
- **Bağlantı Kararlılığı:** Protokol seviyesi `ws.ping/pong` heartbeat, uygulama seviyesi `net:ping/net:pong` RTT ölçümü ve `reconnectToken` tabanlı yeniden bağlanma (Grace Period).
- **Güvenlik:** 6 karakterli Base32 oda kodları (`0/O/1/I` hariç), paket boyutu sınırı, şema ve `__proto__` koruması, IP/soket bazlı hız sınırları (`TRUST_PROXY` destekli).
- **Hosting Bağımsızlığı:** Standart `Dockerfile`, ortam değişkenleri (`PORT`, `HOST`, `TRUST_PROXY`) ve HTTP `/health` & `/ready` uç noktaları.

## Gereksinimler

- **Node.js `>=22.0.0`** (test edildi: `v24.22.0`)

## Kurulum ve Çalıştırma

```bash
npm install
npm start
```

Varsayılan olarak `http://127.0.0.1:3001` üzerinde dinler (`/health` ve `/ready` JSON yanıtı döner).

## Ortam Değişkenleri

Örnek yapılandırma için `.env.example` dosyasına bakın:
- `HOST` (varsayılan: `127.0.0.1`, `PORT` tanımlıysa `0.0.0.0`)
- `PORT` (varsayılan: `3001`)
- `TRUST_PROXY` (`true`/`false`)
- `HEARTBEAT_INTERVAL_MS` (varsayılan: `15000`)
- `RECONNECT_GRACE_MS` (varsayılan: `15000`)
- `ROOM_IDLE_TTL_MS` (varsayılan: `600000`)

## Testler

```bash
npm test
```

## Klasör Yapısı

```text
src/
  core/
    arlox-core.js           # Ana sunucu çekirdeği ve mesaj yönlendirici
    config.js               # Yapılandırma ve varsayılan sabitler
    protocol.js             # Standart mesaj zarfı ve doğrulama
    security.js             # Rate limit, IP tespiti, oda kodu doğrulama
    room-manager.js         # Oda yaşam döngüsü, TTL ve tick yönetimi
    player-manager.js       # PlayerSession ve reconnectToken yönetimi
    connection-manager.js   # WS heartbeat ve bağlantı yaşam döngüsü
    game-module-registry.js # GameModule kayıt ve hata izolasyonu
    health-monitor.js       # /health ve /ready HTTP uç noktaları
  games/
    echo-turn-sample/       # Referans sıra tabanlı örnek oyun modülü
  index.js                  # Sunucu giriş noktası
tests/
  core.test.js
  security.test.js
  connection.test.js
  game-module.test.js
```
