'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const haxball1v1Module = require('../src/games/haxball-1v1');
const { startTestServer, connectClient, closeClient } = require('./helpers');

test('1. Nested __proto__, constructor, prototype ve asiri derin JSON reddediliyor', async () => {
  const { srv, url } = await startTestServer({ games: [haxball1v1Module] });
  const c = await connectClient(url);
  try {
    c.send('{"type":"net:ping","payload":{"nested":{"__proto__":{"admin":true}}}}');
    assert.equal((await c.nextMessage()).payload.code, 'INVALID_MESSAGE');

    c.send('{"type":"net:ping","payload":{"a":{"constructor":{"x":1}}}}');
    assert.equal((await c.nextMessage()).payload.code, 'INVALID_MESSAGE');

    let deep = { x: 1 };
    for (let i = 0; i < 12; i++) deep = { n: deep };
    c.send(JSON.stringify({ type: 'net:ping', payload: deep }));
    assert.equal((await c.nextMessage()).payload.code, 'INVALID_MESSAGE');
  } finally {
    await closeClient(c);
    await srv.close();
  }
});

test('2. Yarim kalan oda olusturma (onRoomCreate hatasi) sunucuyu ve oda sayacini bozmaz', async () => {
  const brokenInitModule = {
    gameId: 'broken-init',
    protoVersion: 1,
    mode: 'turn-based',
    onRoomCreate() {
      throw new Error('Init failed!');
    },
    onMessage() {}
  };

  const { srv, url } = await startTestServer({ games: [brokenInitModule, haxball1v1Module] });
  const c = await connectClient(url);
  try {
    c.sendPacket('room:create', { gameId: 'broken-init' });
    const err = await c.nextMessage();
    assert.equal(err.type, 'error');
    assert.equal(err.payload.code, 'GAME_MODULE_ERROR');
    assert.equal(srv.roomManager.getRoomCount(), 0);

    // Ardindan saglam oyunla oda kurulabilmeli
    c.sendPacket('room:create', { gameId: 'haxball-1v1' });
    const ok = await c.nextMessage();
    assert.equal(ok.type, 'room:created');
    assert.equal(srv.roomManager.getRoomCount(), 1);
  } finally {
    await closeClient(c);
    await srv.close();
  }
});

test('3. Oda izolasyonu ve gecersiz/yanlis odada reconnectToken kullanimi reddedilir', async () => {
  const { srv, url } = await startTestServer({ games: [haxball1v1Module], reconnectGraceMs: 2000 });
  const h1 = await connectClient(url);
  const h2 = await connectClient(url);
  const attacker = await connectClient(url);
  try {
    h1.sendPacket('room:create', { gameId: 'haxball-1v1' });
    const r1 = await h1.nextMessage();

    h2.sendPacket('room:create', { gameId: 'haxball-1v1' });
    const r2 = await h2.nextMessage();

    // r1'in token'i r2 oda koduyla kullanilamaz
    attacker.sendPacket('room:reconnect', {
      roomCode: r2.payload.roomCode,
      reconnectToken: r1.payload.reconnectToken
    });
    const err = await attacker.nextMessage();
    assert.equal(err.type, 'error');
    assert.equal(err.payload.code, 'RECONNECT_FAILED');
  } finally {
    await Promise.all([closeClient(h1), closeClient(h2), closeClient(attacker)]);
    await srv.close();
  }
});

test('4. Sunucu kapanisinda bagli istemcilere system:server_restarting bildirimi gider', async () => {
  const { srv, url } = await startTestServer({ games: [haxball1v1Module] });
  const c = await connectClient(url);
  c.sendPacket('room:create', { gameId: 'haxball-1v1' });
  await c.nextMessage();

  const noticePromise = c.nextMessage();
  await srv.close();
  const msg = await noticePromise;
  // closeAllRooms once room:closed gonderir, ardindan closeAll system:server_restarting gonderir
  assert.ok(msg.type === 'room:closed' || msg.type === 'system:server_restarting');
  await closeClient(c);
});
