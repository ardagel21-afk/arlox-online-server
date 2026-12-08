'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, connectClient, closeClient, httpGetJson } = require('./helpers');
const { generateRoomCode } = require('../src/core/room-manager');

test('1. Sunucu basariyla basliyor, /health donuyor ve temiz kapaniyor', async () => {
  const { srv, httpUrl } = await startTestServer();
  try {
    const addr = srv.getAddress();
    assert.equal(addr.address, '127.0.0.1');
    assert.ok(addr.port > 0);

    const health = await httpGetJson(`${httpUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.status, 'healthy');
    assert.equal(health.json.activeRooms, 0);
    assert.equal(health.json.connections, 0);
    assert.ok(Array.isArray(health.json.games));
    assert.ok(health.json.games.includes('echo-turn-sample'));
    assert.ok(health.json.memoryMb.rss > 0);

    const notFound = await httpGetJson(`${httpUrl}/unknown`);
    assert.equal(notFound.status, 404);
  } finally {
    await srv.close();
    assert.equal(srv.httpServer.listening, false);
  }
});

test('2. Oda olusturma ve 4 rakamli oda kodu uretimi', async () => {
  const { srv, url } = await startTestServer();
  const host = await connectClient(url);
  try {
    host.sendPacket('room:create', { gameId: 'echo-turn-sample', protoVersion: 1 });
    const msg = await host.nextMessage();
    assert.equal(msg.type, 'room:created');
    assert.equal(msg.payload.role, 'host');
    assert.equal(msg.payload.playerId, 'p1');
    assert.equal(msg.payload.roomCode.length, 4);
    assert.match(msg.payload.roomCode, /^\d{4}$/);
    assert.ok(typeof msg.payload.reconnectToken === 'string' && msg.payload.reconnectToken.length >= 16);
  } finally {
    await closeClient(host);
    await srv.close();
  }
});

test('3. Odaya katilma ve her iki tarafa bildirim gitmesi', async () => {
  const { srv, url, httpUrl } = await startTestServer();
  const host = await connectClient(url);
  const guest = await connectClient(url);
  try {
    host.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const created = await host.nextMessage();

    guest.sendPacket('room:join', { roomCode: created.payload.roomCode.toLowerCase() });
    const joined = await guest.nextMessage();
    const peerJoined = await host.nextMessage();

    assert.equal(joined.type, 'room:joined');
    assert.equal(joined.payload.playerId, 'p2');
    assert.equal(joined.payload.role, 'player');
    assert.equal(joined.payload.players.length, 2);

    assert.equal(peerJoined.type, 'room:peer_joined');
    assert.equal(peerJoined.payload.playerId, 'p2');

    const health = await httpGetJson(`${httpUrl}/health`);
    assert.equal(health.json.connections, 2);
    assert.equal(health.json.activeRooms, 1);
  } finally {
    await Promise.all([closeClient(host), closeClient(guest)]);
    await srv.close();
  }
});

test('4. Gecersiz veya bulunamayan oda kodu reddediliyor', async () => {
  const { srv, url } = await startTestServer();
  const client = await connectClient(url);
  try {
    client.sendPacket('room:join', { roomCode: '12AB' });
    const err1 = await client.nextMessage();
    assert.equal(err1.type, 'error');
    assert.equal(err1.payload.code, 'INVALID_ROOM_CODE');

    client.sendPacket('room:join', { roomCode: '9999' });
    const err2 = await client.nextMessage();
    assert.equal(err2.type, 'error');
    assert.equal(err2.payload.code, 'ROOM_NOT_FOUND');
  } finally {
    await closeClient(client);
    await srv.close();
  }
});

test('5. Dolu odaya ucuncu oyuncu katilamiyor', async () => {
  const { srv, url } = await startTestServer();
  const host = await connectClient(url);
  const p2 = await connectClient(url);
  const p3 = await connectClient(url);
  try {
    host.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const created = await host.nextMessage();

    p2.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await p2.nextMessage();
    await host.nextMessage();

    p3.sendPacket('room:join', { roomCode: created.payload.roomCode });
    const err = await p3.nextMessage();
    assert.equal(err.type, 'error');
    assert.equal(err.payload.code, 'ROOM_FULL');
  } finally {
    await Promise.all([closeClient(host), closeClient(p2), closeClient(p3)]);
    await srv.close();
  }
});

test('6. Oyuncunun odadan ayrilmasi ve Host ayrilinca odanin kapanmasi', async () => {
  const { srv, url } = await startTestServer();
  const host = await connectClient(url);
  const p2 = await connectClient(url);
  try {
    host.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const created = await host.nextMessage();

    p2.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await p2.nextMessage();
    await host.nextMessage();
    // game:started mesajlarini tuket
    await host.nextMessage();
    await p2.nextMessage();

    p2.sendPacket('room:leave');
    const leftAck = await p2.nextMessage();
    const peerLeft = await host.nextMessage();
    assert.equal(leftAck.type, 'room:left');
    assert.equal(peerLeft.type, 'room:peer_left');
    assert.equal(peerLeft.payload.playerId, 'p2');
    assert.equal(srv.roomManager.getRoomCount(), 1);

    // Yeni oyuncu katilsin, sonra Host ayrilsin
    const p3 = await connectClient(url);
    p3.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await p3.nextMessage();
    await host.nextMessage();

    host.sendPacket('room:leave');
    const hostLeft = await host.nextMessage();
    const roomClosed = await p3.nextMessage();
    assert.equal(hostLeft.type, 'room:left');
    assert.equal(roomClosed.type, 'room:closed');
    assert.equal(srv.roomManager.getRoomCount(), 0);
    await closeClient(p3);
  } finally {
    await Promise.all([closeClient(host), closeClient(p2)]);
    await srv.close();
  }
});

test('7. Bosta kalan odalar TTL ile temizleniyor', async () => {
  const { srv, url } = await startTestServer({ roomIdleTtlMs: 70, cleanupIntervalMs: 25 });
  const host = await connectClient(url);
  try {
    host.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const created = await host.nextMessage();
    assert.equal(srv.roomManager.getRoomCount(), 1);

    const closed = await host.nextMessage();
    assert.equal(closed.type, 'room:closed');
    assert.equal(closed.payload.roomCode, created.payload.roomCode);
    assert.equal(closed.payload.reason, 'IDLE_TIMEOUT');
    assert.equal(srv.roomManager.getRoomCount(), 0);
  } finally {
    await closeClient(host);
    await srv.close();
  }
});

test('8. 4 rakamli oda kodu cakismasinda benzersiz kod uretiliyor', () => {
  const occupied = new Map();
  for (let i = 0; i < 9998; i++) {
    occupied.set(String(i).padStart(4, '0'), true);
  }
  const code = generateRoomCode(occupied);
  assert.match(code, /^\d{4}$/);
  assert.equal(occupied.has(code), false);
});
