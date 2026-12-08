# ARLOX Online — Oyun İletişim Protokolü Dokümantasyonu (v1)

Bu doküman, ARLOX Online sunucusuna bağlanan tüm gerçek zamanlı ve sıra tabanlı oyunların kullandığı standart WebSocket mesajlaşma protokolünü tanımlar.

---

## 1. Standart Mesaj Zarfı (Envelope)

Tüm istemci ↔ sunucu mesajları UTF-8 JSON nesnesi olarak gönderilir:

```json
{
  "type": "game:input",
  "v": 1,
  "seq": 42,
  "ts": 1733688400123,
  "payload": {}
}
```

| Alan | Zorunlu | Tip | Açıklama |
| :--- | :--- | :--- | :--- |
| `type` | Evet | `string` (1–64) | Mesaj türü (`net:*`, `room:*`, `game:*`, `system:*`, `error`). |
| `payload` | Hayır | `object` | Düz JSON nesnesi (`{}`). `__proto__` ve `constructor` anahtarları yasaktır. |
| `v` | Hayır | `integer` | Oyun protokol sürümü. Gönderilirse odanın `protoVersion` değeriyle eşleşmelidir. |
| `seq` | Hayır | `integer >= 0` | Artan sıra numarası. Eski/tekrar eden `seq` değerleri `STALE_MESSAGE` ile reddedilir. |
| `ts` | Hayır | `number` | Zaman damgası (ms). Sunucu giden paketlere kendi `ts` değerini ekler. |

---

## 2. Çekirdek Sistem ve Oda Mesajları

### 2.1. Ağ ve Sistem (`net:*`, `system:*`)
| Mesaj Türü | Yön | Payload | Açıklama |
| :--- | :--- | :--- | :--- |
| `net:ping` | İstemci → Sunucu | `{ ts? }` | RTT (gecikme) ölçümü ve aktivite güncellemesi. |
| `net:pong` | Sunucu → İstemci | `{ clientTs, serverTime }` | `seq` korunarak dönülür. |
| `system:server_restarting` | Sunucu → İstemci | `{ reason, retryAfterMs }` | Sunucu kapanışı/yeniden başlatma bildirimi. |

### 2.2. Oda ve Oturum (`room:*`)
| Mesaj Türü | Yön | Payload | Açıklama |
| :--- | :--- | :--- | :--- |
| `room:create` | İstemci → Sunucu | `{ gameId, protoVersion?, maxPlayers?, meta? }` | Yeni oda oluşturur; `room:created` döner. |
| `room:created` | Sunucu → Host | `{ roomCode, gameId, protoVersion, playerId, role, reconnectToken, maxPlayers }` | 6 karakterli Base32 kod ve gizli `reconnectToken` döner. |
| `room:join` | İstemci → Sunucu | `{ roomCode, gameId?, protoVersion?, meta? }` | Odaya katılır; katılana `room:joined`, diğerlerine `room:peer_joined` gider. |
| `room:joined` | Sunucu → Katılan | `{ roomCode, gameId, protoVersion, playerId, role, reconnectToken, players, snapshot }` | Başlangıç oyuncu listesi ve oyun `snapshot` özetini içerir. |
| `room:peer_joined` | Sunucu → Oda | `{ roomCode, playerId, role, meta }` | Yeni oyuncu bildirimi. |
| `room:reconnect` | İstemci → Sunucu | `{ roomCode?, reconnectToken }` | Kopan oturumu geri bağlar; `room:reconnected` + güncel `snapshot` döner. |
| `room:reconnected` | Sunucu → Dönen | `{ roomCode, gameId, protoVersion, playerId, role, players, snapshot }` | Tam senkronizasyon paketi. |
| `room:peer_reconnecting` | Sunucu → Oda | `{ roomCode, playerId, role, graceMs }` | Oyuncu koptu, Grace Period başladı. |
| `room:peer_reconnected` | Sunucu → Oda | `{ roomCode, playerId, role }` | Oyuncu başarıyla döndü. |
| `room:leave` | İstemci → Sunucu | `{}` | Odadan isteyerek ayrılma (`room:left` + `room:peer_left` veya `room:closed`). |
| `room:closed` | Sunucu → Oda | `{ roomCode, reason }` | Host ayrıldı, zaman aşımı veya sunucu kapanışı. |

---

## 3. Standart Oyun Protokolü Mesajları (`game:*`)

Tüm `game:*` mesajları çekirdek tarafından yalnızca oyuncunun kendi odasındaki ilgili `GameModule`'e yönlendirilir.

### 3.1. Oyun Yaşam Döngüsü
| Mesaj Türü | Yön | Yetki | Açıklama |
| :--- | :--- | :--- | :--- |
| `game:start` | İstemci → Sunucu | Yalnızca `host` | Maçı/oyunu başlatır → odaya `game:started` yayınlanır. |
| `game:pause` | İstemci → Sunucu | Yalnızca `host` / Sunucu | Oyunu duraklatır → `game:paused`. |
| `game:resume` | İstemci → Sunucu | Yalnızca `host` / Sunucu | Oyunu devam ettirir → `game:resumed`. |
| `game:end` | İstemci → Sunucu | Yalnızca `host` / Sunucu | Oyunu sonlandırır (`summary?`) → `game:ended`. |

### 3.2. Gerçek Zamanlı ve Sıra Tabanlı Veri Akışı
| Mesaj Türü | Yön | Açıklama |
| :--- | :--- | :--- |
| `game:input` | Oyuncu → Sunucu → Host | Gerçek zamanlı oyuncu girdisi (`seq` ile sıralı, duplicate/interval korumalı). |
| `game:state` | Host/Sunucu → Oyuncular | Gerçek zamanlı durum özeti (`seq` ile sıralı, tekil serileştirme + backpressure korumalı). |
| `game:move` / `game:action` | Oyuncu → Sunucu | Sıra tabanlı hamle/aksiyon. Sunucu sıra ve kural doğrulaması yapar. |
| `game:move_applied` / `game:action_applied` | Sunucu → Oda | Onaylanmış hamle ve yeni sıra bilgisi. |
| `game:rejected` | Sunucu → İstemci | Kural/sıra dışı hamle reddi (`reason`). |
| `game:event` | Sunucu → Oda | Genel amaçlı oyun olayı (gol, tur sonu vb.). |
| `game:snapshot_request` | İstemci → Sunucu | İstemci tam durum özeti talep eder. |
| `game:snapshot` | Sunucu → İstemci | Modülün `getSnapshot()` çıktısını (`{ roomCode, gameId, v, snapshot }`) döner. |

---

## 4. Hata Kodları (`error`)

| Kod | Anlamı |
| :--- | :--- |
| `PAYLOAD_TOO_LARGE` | Paket modül/sunucu byte sınırını aştı. |
| `INVALID_JSON` / `INVALID_MESSAGE` | Bozuk JSON veya geçersiz zarf yapısı. |
| `RATE_LIMITED` / `JOIN_RATE_LIMITED` / `ROOM_CREATE_RATE_LIMITED` | Hız sınırı aşıldı. |
| `UNKNOWN_GAME` / `VERSION_MISMATCH` | Tanımsız `gameId` veya uyumsuz `protoVersion` / `v`. |
| `INVALID_ROOM_CODE` / `ROOM_NOT_FOUND` / `ROOM_FULL` / `ROOM_CLOSED` | Oda kodu/durum hataları. |
| `NOT_IN_ROOM` / `UNAUTHORIZED_ROLE` | Oda dışı işlem veya yetkisiz rol (`host` gerektiren mesajlar). |
| `STALE_MESSAGE` | Eski veya tekrar eden `seq` numarası. |
| `RECONNECT_FAILED` | Geçersiz veya süresi dolmuş `reconnectToken`. |
| `GAME_MODULE_ERROR` | Oyun modülü içi yakalanan hata (diğer odaları etkilemez). |
