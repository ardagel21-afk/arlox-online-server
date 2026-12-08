'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const echoTurnSampleModule = require('../src/games/echo-turn-sample');
const realtimeRelaySampleModule = require('../src/games/realtime-relay-sample');
const { startTestServer, connectClient, closeClient } = require('./helpers');

test('1. Gercek zamanli oyun yasam dongusu: start, input, state, pause, resume, end', async () => {
  const { srv, url } = await startTestServer({
    games: [realtimeRelaySampleModule]
  });
  const host = await connectClient(url);
  const guest = await connectClient(url);

  try {
    host.sendPacket('room:create', { gameId: 'realtime-relay-sample', protoVersion: 1 });
    const created = await host.nextMessage();

    guest.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await guest.nextMessage(); // room:joined
    await host.nextMessage(); // room:peer_joined

    // Host oyunu baslatir
    host.sendPacket('game:start', {});
    assert.equal((await host.nextMessage()).type, 'game:started');
    assert.equal((await guest.nextMessage()).type, 'game:started');

    // Guest girdi gonderir
    guest.sendPacket('game:input', { x: 1, y: -0.5, action: true }, 1);
    const relayedInput = await host.nextMessage();
    assert.equal(relayedInput.type, 'game:input');
    assert.equal(relayedInput.seq, 1);
    assert.equal(relayedInput.payload.fromPlayerId, 'p2');
    assert.equal(relayedInput.payload.input.x, 1);

    // Host durum gonderir
    host.sendPacket('game:state', { state: { p1: [10, 20], p2: [50, 60], tick: 1 } }, 1);
    const relayedState = await guest.nextMessage();
    assert.equal(relayedState.type, 'game:state');
    assert.equal(relayedState.seq, 1);
    assert.deepEqual(relayedState.payload.state.p1, [10, 20]);

    // Pause / Resume
    host.sendPacket('game:pause', { reason: 'MOLA' });
    assert.equal((await host.nextMessage()).type, 'game:paused');
    assert.equal((await guest.nextMessage()).type, 'game:paused');

    host.sendPacket('game:resume', {});
    assert.equal((await host.nextMessage()).type, 'game:resumed');
    assert.equal((await guest.nextMessage()).type, 'game:resumed');

    // End
    host.sendPacket('game:end', { reason: 'MATCH_COMPLETE', summary: { score: [2, 1] } });
    const endH = await host.nextMessage();
    const endG = await guest.nextMessage();
    assert.equal(endH.type, 'game:ended');
    assert.equal(endG.payload.reason, 'MATCH_COMPLETE');
    assert.deepEqual(endG.payload.summary, { score: [2, 1] });
  } finally {
    await Promise.all([closeClient(host), closeClient(guest)]);
    await srv.close();
  }
});

test('2. Sira tabanli oyun mesajlasmasi (game:move, game:action, game:end)', async () => {
  const { srv, url } = await startTestServer({
    games: [echoTurnSampleModule]
  });
  const p1 = await connectClient(url);
  const p2 = await connectClient(url);

  try {
    p1.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const created = await p1.nextMessage();

    p2.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await p2.nextMessage();
    await p1.nextMessage();
    await p1.nextMessage(); // game:started
    await p2.nextMessage(); // game:started

    p1.sendPacket('game:move', { value: 'e4' }, 1);
    const m1 = await p1.nextMessage();
    const m2 = await p2.nextMessage();
    assert.equal(m1.type, 'game:move_applied');
    assert.equal(m2.payload.nextTurn, 'p2');

    p2.sendPacket('game:action', { value: 'e5' }, 1);
    const m3 = await p1.nextMessage();
    await p2.nextMessage();
    assert.equal(m3.payload.move.value, 'e5');
    assert.equal(m3.payload.nextTurn, 'p1');

    p1.sendPacket('game:end', {});
    assert.equal((await p1.nextMessage()).type, 'game:ended');
    assert.equal((await p2.nextMessage()).type, 'game:ended');
  } finally {
    await Promise.all([closeClient(p1), closeClient(p2)]);
    await srv.close();
  }
});

test('3. Snapshot aktarimi (game:snapshot_request) ve reconnect sonrasi senkronizasyon', async () => {
  const { srv, url } = await startTestServer({
    games: [realtimeRelaySampleModule],
    reconnectGraceMs: 2000
  });
  const host = await connectClient(url);
  const guest = await connectClient(url);
  let guest2 = null;

  try {
    host.sendPacket('room:create', { gameId: 'realtime-relay-sample' });
    const created = await host.nextMessage();
    const roomCode = created.payload.roomCode;

    guest.sendPacket('room:join', { roomCode });
    const joined = await guest.nextMessage();
    const token = joined.payload.reconnectToken;
    await host.nextMessage(); // peer_joined

    host.sendPacket('game:start', {});
    await host.nextMessage();
    await guest.nextMessage();

    host.sendPacket('game:state', { state: { score: [3, 2], phase: 'mid' } }, 1);
    await guest.nextMessage();

    // Guest manuel snapshot ister
    guest.sendPacket('game:snapshot_request', {});
    const snapMsg = await guest.nextMessage();
    assert.equal(snapMsg.type, 'game:snapshot');
    assert.deepEqual(snapMsg.payload.snapshot.lastState, { score: [3, 2], phase: 'mid' });

    // Guest kopar ve reconnectToken ile doner
    await closeClient(guest);
    await host.nextMessage(); // room:peer_reconnecting
    await host.nextMessage(); // game:paused

    guest2 = await connectClient(url);
    guest2.sendPacket('room:reconnect', { roomCode, reconnectToken: token });
    const reconnected = await guest2.nextMessage();
    assert.equal(reconnected.type, 'room:reconnected');
    assert.deepEqual(reconnected.payload.snapshot.lastState, { score: [3, 2], phase: 'mid' });
  } finally {
    await Promise.all([closeClient(host), closeClient(guest), closeClient(guest2)]);
    await srv.close();
  }
});

test('4. Mesaj siralamasi (seq), eski/tekrar mesaj reddi ve kayip paket toleransi', async () => {
  const { srv, url } = await startTestServer({
    games: [realtimeRelaySampleModule]
  });
  const host = await connectClient(url);
  const guest = await connectClient(url);

  try {
    host.sendPacket('room:create', { gameId: 'realtime-relay-sample' });
    const created = await host.nextMessage();
    guest.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await guest.nextMessage();
    await host.nextMessage();

    host.sendPacket('game:start', {});
    await host.nextMessage();
    await guest.nextMessage();

    // seq=10 gonderildi (aradaki 2..9 kayip olsa bile seq=10 kabul edilmeli)
    guest.sendPacket('game:input', { x: 0.5 }, 10);
    const in10 = await host.nextMessage();
    assert.equal(in10.seq, 10);

    // Eski seq=5 gelirse STALE_MESSAGE ile reddedilmeli
    guest.sendPacket('game:input', { x: -1 }, 5);
    const staleErr = await guest.nextMessage();
    assert.equal(staleErr.type, 'error');
    assert.equal(staleErr.payload.code, 'STALE_MESSAGE');

    // Ayni seq=10 tekrar gelirse yine STALE_MESSAGE
    guest.sendPacket('game:input', { x: 0.5 }, 10);
    const dupErr = await guest.nextMessage();
    assert.equal(dupErr.payload.code, 'STALE_MESSAGE');
  } finally {
    await Promise.all([closeClient(host), closeClient(guest)]);
    await srv.close();
  }
});

test('5. Protokol surum uyusmazligi, hatali ve yetkisiz oyun mesajlari reddediliyor', async () => {
  const { srv, url } = await startTestServer({
    games: [realtimeRelaySampleModule]
  });
  const host = await connectClient(url);
  const guest = await connectClient(url);

  try {
    host.sendPacket('room:create', { gameId: 'realtime-relay-sample', protoVersion: 1 });
    const created = await host.nextMessage();
    guest.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await guest.nextMessage();
    await host.nextMessage();

    // Mesaj zarfinda yanlis surum (v: 99)
    guest.send(JSON.stringify({ type: 'game:input', v: 99, payload: { x: 1 } }));
    const verErr = await guest.nextMessage();
    assert.equal(verErr.type, 'error');
    assert.equal(verErr.payload.code, 'VERSION_MISMATCH');

    // Yetkisiz rol: Guest game:start veya game:state gonderemez
    guest.sendPacket('game:start', {});
    assert.equal((await guest.nextMessage()).payload.code, 'UNAUTHORIZED_ROLE');

    guest.sendPacket('game:state', { state: { hacked: true } });
    assert.equal((await guest.nextMessage()).payload.code, 'UNAUTHORIZED_ROLE');

    // Hatali payload: Host state obje degil
    host.sendPacket('game:state', { state: 'invalid' });
    assert.equal((await host.nextMessage()).payload.code, 'INVALID_MESSAGE');

    // Desteklenmeyen oyun aksiyonu
    host.sendPacket('game:unknown_action', {});
    const rej = await host.nextMessage();
    assert.equal(rej.type, 'game:rejected');
    assert.equal(rej.payload.reason, 'UNSUPPORTED_ACTION');
  } finally {
    await Promise.all([closeClient(host), closeClient(guest)]);
    await srv.close();
  }
});

test('6. Backpressure: bufferedAmount limiti asildiginda paket dusurulur, sunucu cokmez', async () => {
  const { srv, url } = await startTestServer({
    games: [realtimeRelaySampleModule],
    maxBufferedBytes: 10 // Bilerek cok dusuk esik
  });
  const host = await connectClient(url);
  const guest = await connectClient(url);

  try {
    host.sendPacket('room:create', { gameId: 'realtime-relay-sample' });
    const created = await host.nextMessage();
    guest.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await guest.nextMessage();
    await host.nextMessage();

    const room = srv.roomManager.getRoom(created.payload.roomCode);
    const ctx = srv.roomManager.createRoomContext(room);
    const guestSession = room.players.get('p2');

    // bufferedAmount degerini simule et (gercek yavas soket gibi)
    Object.defineProperty(guestSession.ws, 'bufferedAmount', {
      get: () => 5000,
      configurable: true
    });

    const stats = ctx.broadcast('game:state', { state: { tick: 1 } }, 'p1');
    assert.equal(stats.sent, 0);
    assert.equal(stats.dropped, 1);

    // Sunucu saglikli kalmaya devam etmeli
    host.sendPacket('net:ping', { ts: 1 });
    assert.equal((await host.nextMessage()).type, 'net:pong');
  } finally {
    await Promise.all([closeClient(host), closeClient(guest)]);
    await srv.close();
  }
});

test('7. Birden fazla oyun modulunun (realtime + turn-based) eszamanli calismasi ve gecikme toleransi', async () => {
  const { srv, url } = await startTestServer({
    games: [realtimeRelaySampleModule, echoTurnSampleModule]
  });
  const rtHost = await connectClient(url);
  const rtGuest = await connectClient(url);
  const tbP1 = await connectClient(url);
  const tbP2 = await connectClient(url);

  try {
    // Gercek zamanli oda
    rtHost.sendPacket('room:create', { gameId: 'realtime-relay-sample' });
    const rtCreated = await rtHost.nextMessage();
    rtGuest.sendPacket('room:join', { roomCode: rtCreated.payload.roomCode });
    await rtGuest.nextMessage();
    await rtHost.nextMessage();
    rtHost.sendPacket('game:start', {});
    await rtHost.nextMessage();
    await rtGuest.nextMessage();

    // Sira tabanli oda
    tbP1.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const tbCreated = await tbP1.nextMessage();
    tbP2.sendPacket('room:join', { roomCode: tbCreated.payload.roomCode });
    await tbP2.nextMessage();
    await tbP1.nextMessage();
    await tbP1.nextMessage(); // game:started
    await tbP2.nextMessage(); // game:started

    // Eszamanli mesajlar
    rtGuest.sendPacket('game:input', { x: 1, y: 0 }, 1);
    tbP1.sendPacket('game:move', { value: 'D4' }, 1);

    const rtIn = await rtHost.nextMessage();
    const tbMove1 = await tbP1.nextMessage();
    const tbMove2 = await tbP2.nextMessage();

    assert.equal(rtIn.type, 'game:input');
    assert.equal(tbMove1.type, 'game:move_applied');
    assert.equal(tbMove2.payload.move.value, 'D4');
  } finally {
    await Promise.all([closeClient(rtHost), closeClient(rtGuest), closeClient(tbP1), closeClient(tbP2)]);
    await srv.close();
  }
});
