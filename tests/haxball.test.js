'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const haxball1v1Module = require('../src/games/haxball-1v1');
const { startTestServer, connectClient, closeClient } = require('./helpers');

const ASYA_HAXBALL_DIR = 'D:\\_-ARLOX-_\\Çalışmalar\\Uygulama Geliştirme\\Oyun Çalışmalarım\\Asya için Eğitim Platformu Oyun Projesi\\Asya Eğitim Platformu Uygulaması\\Games\\Haxball';
const haxballJsPath = path.join(ASYA_HAXBALL_DIR, 'haxball.js');
const haxballHtmlPath = path.join(ASYA_HAXBALL_DIR, 'haxball.html');

test('1. Haxball yerel oyun modlari korunuyor ve ARLOX 4 rakamli istemci entegrasyonu hazir', () => {
  const haxballJs = fs.readFileSync(haxballJsPath, 'utf8');
  const haxballHtml = fs.readFileSync(haxballHtmlPath, 'utf8');

  for (const mode of ["'vs-ai'", "'vs-player'", "'solo-2v2'", "'coop-2v2'", "'online-host'", "'online-guest'"]) {
    assert.ok(haxballJs.includes(mode), `Missing mode ${mode}`);
  }
  assert.ok(haxballJs.includes('FIXED_STEP_MS = 1000 / 120'));
  assert.ok(haxballJs.includes("ONLINE_GAME_ID = 'haxball-1v1'"));
  assert.ok(haxballJs.includes('room:reconnect'));
  assert.ok(haxballJs.includes('game:input') && haxballJs.includes('game:state'));

  assert.ok(haxballHtml.includes('maxlength="4"') && haxballHtml.includes('inputmode="numeric"'));
  assert.ok(haxballHtml.includes('id="online-room-code-display"'));
  assert.ok(haxballHtml.includes('id="online-room-code-input"'));
});

test('2. Haxball-1v1 oda olusturma, katilma, yanlis kod ve dolu oda kontrolleri', async () => {
  const { srv, url } = await startTestServer({ games: [haxball1v1Module] });
  const host = await connectClient(url);
  const guest = await connectClient(url);
  const third = await connectClient(url);

  try {
    host.sendPacket('room:create', { gameId: 'haxball-1v1', protoVersion: 1 });
    const created = await host.nextMessage();
    assert.equal(created.type, 'room:created');
    assert.equal(created.payload.gameId, 'haxball-1v1');
    assert.equal(created.payload.roomCode.length, 4);
    assert.match(created.payload.roomCode, /^\d{4}$/);

    // Yanlis format ve bulunamayan oda
    third.sendPacket('room:join', { roomCode: '12AB', gameId: 'haxball-1v1' });
    assert.equal((await third.nextMessage()).payload.code, 'INVALID_ROOM_CODE');

    third.sendPacket('room:join', { roomCode: '9999', gameId: 'haxball-1v1' });
    assert.equal((await third.nextMessage()).payload.code, 'ROOM_NOT_FOUND');

    // Guest katilir
    guest.sendPacket('room:join', { roomCode: created.payload.roomCode, gameId: 'haxball-1v1', protoVersion: 1 });
    const joined = await guest.nextMessage();
    const peerJoined = await host.nextMessage();
    const startedH = await host.nextMessage();
    const startedG = await guest.nextMessage();

    assert.equal(joined.type, 'room:joined');
    assert.equal(peerJoined.type, 'room:peer_joined');
    assert.equal(startedH.type, 'game:started');
    assert.equal(startedG.type, 'game:started');

    // Ucuncu oyuncu reddedilir
    third.sendPacket('room:join', { roomCode: created.payload.roomCode, gameId: 'haxball-1v1' });
    assert.equal((await third.nextMessage()).payload.code, 'ROOM_FULL');
  } finally {
    await Promise.all([closeClient(host), closeClient(guest), closeClient(third)]);
    await srv.close();
  }
});

test('3. Haxball Host-Guest senkronizasyonu, paket boyutu, clamping, yetki ve eski seq reddi', async () => {
  const { srv, url } = await startTestServer({ games: [haxball1v1Module] });
  const host = await connectClient(url);
  const guest = await connectClient(url);

  try {
    host.sendPacket('room:create', { gameId: 'haxball-1v1', protoVersion: 1 });
    const created = await host.nextMessage();

    guest.sendPacket('room:join', { roomCode: created.payload.roomCode, gameId: 'haxball-1v1' });
    await guest.nextMessage();
    await host.nextMessage();
    await host.nextMessage(); // game:started
    await guest.nextMessage(); // game:started

    // Guest girdi gonderir (ax > 1 clamping testi)
    guest.sendPacket('game:input', { ax: 3.5, ay: -0.5, kick: true }, 1);
    const relayedIn = await host.nextMessage();
    assert.equal(relayedIn.type, 'game:input');
    assert.equal(relayedIn.seq, 1);
    assert.equal(relayedIn.payload.ax, 1);
    assert.equal(relayedIn.payload.ay, -0.5);
    assert.equal(relayedIn.payload.kick, true);

    // Eski seq=1 tekrar gelirse STALE_MESSAGE
    guest.sendPacket('game:input', { ax: 0, ay: 0, kick: false }, 1);
    assert.equal((await guest.nextMessage()).payload.code, 'STALE_MESSAGE');

    // Host kompakt state snapshot gonderir
    const statePayload = {
      state: {
        v: 1,
        q: 1,
        p1: [250.5, 250, 1.2, 0, 1, 0],
        p2: [650.2, 248.4, -0.8, 0.2, 0, 1],
        b: [450, 250, 2.5, -0.1],
        s: [1, 0],
        t: 112,
        g: 1
      }
    };
    const envelopeBytes = Buffer.byteLength(JSON.stringify({ type: 'game:state', v: 1, seq: 1, ts: Date.now(), payload: statePayload }), 'utf8');
    assert.ok(envelopeBytes <= 512, `Haxball state packet too large: ${envelopeBytes}`);

    host.sendPacket('game:state', statePayload, 1);
    const relayedState = await guest.nextMessage();
    assert.equal(relayedState.type, 'game:state');
    assert.deepEqual(relayedState.payload.state.s, [1, 0]);

    // Yetkisiz rol kontrolleri
    guest.sendPacket('game:state', statePayload, 2);
    assert.equal((await guest.nextMessage()).payload.code, 'UNAUTHORIZED_ROLE');

    host.sendPacket('game:input', { ax: 0, ay: 0, kick: false }, 1);
    assert.equal((await host.nextMessage()).payload.code, 'UNAUTHORIZED_ROLE');
  } finally {
    await Promise.all([closeClient(host), closeClient(guest)]);
    await srv.close();
  }
});

test('4. Haxball baglanti kopmasi, reconnect senkronizasyonu ve oyuncu ayrilma yonetimi', async () => {
  const { srv, url } = await startTestServer({
    games: [haxball1v1Module],
    reconnectGraceMs: 2000
  });
  const host = await connectClient(url);
  const guest = await connectClient(url);
  let guestReconnected = null;

  try {
    host.sendPacket('room:create', { gameId: 'haxball-1v1', protoVersion: 1 });
    const created = await host.nextMessage();
    const roomCode = created.payload.roomCode;

    guest.sendPacket('room:join', { roomCode, gameId: 'haxball-1v1' });
    const joined = await guest.nextMessage();
    const guestToken = joined.payload.reconnectToken;
    await host.nextMessage(); // peer_joined
    await host.nextMessage(); // game:started
    await guest.nextMessage(); // game:started

    // Host son durumu gonderir
    host.sendPacket('game:state', {
      state: { v: 1, q: 5, p1: [100, 200, 0, 0, 1, 0], p2: [700, 200, 0, 0, 0, 0], b: [450, 250, 0, 0], s: [2, 1], t: 85, g: 1 }
    }, 5);
    await guest.nextMessage();

    // Guest baglantisi kopar
    await closeClient(guest);
    assert.equal((await host.nextMessage()).type, 'game:paused');
    assert.equal((await host.nextMessage()).type, 'room:peer_reconnecting');

    // Guest reconnectToken ile geri baglanir ve son state'i snapshot icinde alir
    guestReconnected = await connectClient(url);
    guestReconnected.sendPacket('room:reconnect', { roomCode, reconnectToken: guestToken });
    const reconnectedMsg = await guestReconnected.nextMessage();
    assert.equal(reconnectedMsg.type, 'room:reconnected');
    assert.deepEqual(reconnectedMsg.payload.snapshot.state.s, [2, 1]);
    assert.equal((await host.nextMessage()).type, 'game:resumed');
    assert.equal((await host.nextMessage()).type, 'room:peer_reconnected');

    // Guest odadan ayrilir -> Host'a room:peer_left gider
    guestReconnected.sendPacket('room:leave', {});
    assert.equal((await guestReconnected.nextMessage()).type, 'room:left');
    assert.equal((await host.nextMessage()).type, 'room:peer_left');
  } finally {
    await Promise.all([closeClient(host), closeClient(guest), closeClient(guestReconnected)]);
    await srv.close();
  }
});
