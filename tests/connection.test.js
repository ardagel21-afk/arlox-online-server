'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, connectClient, closeClient } = require('./helpers');

test('1. Uygulama seviyesi net:ping / net:pong RTT olcumu calisiyor', async () => {
  const { srv, url } = await startTestServer();
  const c = await connectClient(url);
  try {
    c.sendPacket('net:ping', { ts: 123456 }, 7);
    const pong = await c.nextMessage();
    assert.equal(pong.type, 'net:pong');
    assert.equal(pong.seq, 7);
    assert.equal(pong.payload.clientTs, 123456);
    assert.ok(Number.isFinite(pong.payload.serverTime));
  } finally {
    await closeClient(c);
    await srv.close();
  }
});

test('2. Protokol seviyesi Heartbeat (ws.ping/pong) aktif baglantiyi koruyor, yanitsiz soketi dusuruyor', async () => {
  const { srv, url } = await startTestServer({ heartbeatIntervalMs: 50, reconnectGraceMs: 0 });
  const healthy = await connectClient(url);
  const silent = await connectClient(url);

  try {
    // silent soketin otomatik pong yanitini devre disi birak (yarim-acik kopma simulasyonu)
    silent.pong = () => {};

    let pingReceivedByHealthy = false;
    healthy.on('ping', () => { pingReceivedByHealthy = true; });

    const silentClosed = new Promise((resolve) => silent.once('close', resolve));
    await silentClosed;

    assert.equal(pingReceivedByHealthy, true);
    assert.equal(srv.connectionManager.getActiveCount(), 1);
  } finally {
    await closeClient(healthy);
    await closeClient(silent);
    await srv.close();
  }
});

test('3. Baglanti koptugunda reconnectToken ile ayni odaya yeniden baglanilabiliyor ve durum senkronize oluyor', async () => {
  const { srv, url } = await startTestServer({ reconnectGraceMs: 2000 });
  const host = await connectClient(url);
  const p2 = await connectClient(url);
  let p2Reconnected = null;

  try {
    host.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    await host.nextMessage();
    const created = await srv.roomManager.rooms.values().next().value;
    const roomCode = created.code;

    p2.sendPacket('room:join', { roomCode });
    const joined = await p2.nextMessage();
    const token = joined.payload.reconnectToken;
    await host.nextMessage(); // peer_joined
    await host.nextMessage(); // game:started
    await p2.nextMessage(); // game:started

    // p1 bir hamle yapsin
    host.sendPacket('game:move', { value: 'hamle-1' });
    await host.nextMessage();
    await p2.nextMessage();

    // p2 baglantisi aniden kopsun
    await closeClient(p2);
    const reconnectingNotice = await host.nextMessage();
    assert.equal(reconnectingNotice.type, 'room:peer_reconnecting');
    assert.equal(reconnectingNotice.payload.playerId, 'p2');

    // p2 yeni soketle reconnectToken kullanarak geri donsun
    p2Reconnected = await connectClient(url);
    p2Reconnected.sendPacket('room:reconnect', { roomCode, reconnectToken: token });
    const reconnectedMsg = await p2Reconnected.nextMessage();
    const hostPeerReconnected = await host.nextMessage();

    assert.equal(reconnectedMsg.type, 'room:reconnected');
    assert.equal(reconnectedMsg.payload.playerId, 'p2');
    assert.equal(reconnectedMsg.payload.snapshot.moves.length, 1);
    assert.equal(reconnectedMsg.payload.snapshot.currentTurn, 'p2');
    assert.equal(hostPeerReconnected.type, 'room:peer_reconnected');
  } finally {
    await Promise.all([closeClient(host), closeClient(p2), closeClient(p2Reconnected)]);
    await srv.close();
  }
});

test('4. Reconnect grace suresi dolunca oyuncu cikariliyor ve host koptuysa oda kapatiliyor', async () => {
  const { srv, url } = await startTestServer({ reconnectGraceMs: 60 });
  const host = await connectClient(url);
  const p2 = await connectClient(url);

  try {
    host.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const created = await host.nextMessage();

    p2.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await p2.nextMessage();
    await host.nextMessage();
    await host.nextMessage();
    await p2.nextMessage();

    // Host baglantisini kapatir ve grace suresi icinde donmez
    await closeClient(host);
    const reconnecting = await p2.nextMessage();
    assert.equal(reconnecting.type, 'room:peer_reconnecting');

    const closed = await p2.nextMessage();
    assert.equal(closed.type, 'room:closed');
    assert.equal(closed.payload.reason, 'RECONNECT_TIMEOUT');
    assert.equal(srv.roomManager.getRoomCount(), 0);
  } finally {
    await Promise.all([closeClient(host), closeClient(p2)]);
    await srv.close();
  }
});
