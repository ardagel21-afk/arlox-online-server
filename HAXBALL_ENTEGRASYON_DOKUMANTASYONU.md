# ARLOX Online — Haxball Entegrasyon Dokümantasyonu (`haxball-1v1`)

Bu doküman, Asya Eğitim Platformu Haxball oyununun ARLOX Online ortak sunucu altyapısına (`gameId: 'haxball-1v1'`, `protoVersion: 1`) nasıl bağlandığını açıklar.

---

## 1. Mimari Özet

- **Sunucu Modülü:** [src/games/haxball-1v1/index.js](file:///d:/_-ARLOX-_/Çalışmalar/Uygulama%20Geliştirme/Arlox%20Online%20Server/src/games/haxball-1v1/index.js)
- **İstemci Dosyaları:** `Games/Haxball/haxball.html` ve `Games/Haxball/haxball.js`
- **Ağ Modeli:** **Host-Authoritative Relay (`realtime-relay`)**
  - Fizik motoru (`FIXED_STEP_MS = 1000 / 120`, 120 Hz) Host cihazında çalışır.
  - Guest, girişlerini ~30 Hz (`33 ms`) sıklıkla `game:input` olarak gönderir.
  - Host, sıkıştırılmış oyun durumunu 25 Hz (`40 ms`) sıklıkla `game:state` olarak yayınlar; Guest tarafında `interpolateGuestSnapshot()` (`lerp`) ile yumuşatılır.
  - Sunucu yalnızca doğrulama (eksen `[-1, 1]` clamping, `seq` sıralama, rol yetkisi, `<= 512 byte` paket limiti), `getSnapshot` önbellekleme ve `reconnectToken` oturum sürekliliğini yürütür.

---

## 2. Eski Protokol vs ARLOX Online Protokolü

| Özellik | Eski Protokol (`asya-haxball-room-server`) | Yeni Protokol (`ARLOX Online / haxball-1v1`) |
| :--- | :--- | :--- |
| **Oda Kodu** | 4 rakam (`0000–9999`) | **6 karakterli Base32** (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, `0/O/1/I` hariç) |
| **Oda Oluşturma / Katılma** | `create_room` / `join_room` | `room:create { gameId: 'haxball-1v1', protoVersion: 1 }` / `room:join` |
| **Girdi & Durum Mesajları** | `relay_input` / `relay_state` | Standart zarf içinde `game:input` / `game:state` (`v`, `seq`, `ts`, `payload`) |
| **Kopma & Yeniden Bağlanma** | Yok (kopunca maç durur, menüye dönülür) | `reconnectToken` + `15 sn` Grace Period (`room:reconnect` / `room:reconnected`) |
| **Durum Senkronizasyonu** | Sadece sonraki canlı paketle | `room:joined` ve `room:reconnected` içinde son `snapshot` aktarımı |
| **Heartbeat / Ping** | İstemci `ping` göndermiyordu | İstemci `5 sn` aralıkla `net:ping` + sunucu `15 sn` `ws.ping/pong` |
| **Sunucu URL Yapılandırması** | `window.HAXBALL_WS_URL` | `window.ARLOX_WS_URL \|\| window.HAXBALL_WS_URL \|\| 'ws://127.0.0.1:3001'` |

---

## 3. İstemci Bağlantı ve Yeniden Bağlanma Akışı

1. **Oda Oluşturma:** Host `room:create` gönderir → `room:created` ile 6 karakterli kodu ve `reconnectToken`'ı alır.
2. **Odaya Katılma:** Guest 6 karakterli kodu girer → `room:join` gönderir → Guest `room:joined`, Host `room:peer_joined` ve her ikisi `game:started` alır.
3. **Maç İçi Kopma:** Beklenmedik `ws.onclose` durumunda istemci (`scheduleOnlineReconnect`) üstel geri çekilme (`1s, 2s, 4s, 8s`) ile en fazla 5 kez `room:reconnect { roomCode, reconnectToken }` dener.
4. **Duraklatma ve Devam:** Karşı taraf koptuğunda sunucu `game:paused` ve `room:peer_reconnecting` yayınlar; oyuncu 15 saniye içinde dönerse `game:resumed` ve `room:peer_reconnected` ile maç kaldığı yerden devam eder.
