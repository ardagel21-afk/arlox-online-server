'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, connectClient, closeClient } = require('./helpers');

test('1. Gecersiz JSON, eksik type, bilinmeyen type ve __proto__ enjeksiyonu reddediliyor', async () => {
  const { srv, url } = await startTestServer();
  const c = await connectClient(url);
  try {
    c.send('{bozuk-json');
    assert.equal((await c.nextMessage()).payload.code, 'INVALID_JSON');

    c.send(JSON.stringify({ payload: {} }));
    assert.equal((await c.nextMessage()).payload.code, 'INVALID_MESSAGE');

    c.send('{"type":"net:ping","__proto__":{"polluted":true}}');
    assert.equal((await c.nextMessage()).payload.code, 'INVALID_MESSAGE');

    c.sendPacket('bilinmeyen:olay', {});
    assert.equal((await c.nextMessage()).payload.code, 'UNKNOWN_TYPE');
  } finally {
    await closeClient(c);
    await srv.close();
  }
});

test('2. Asiri buyuk mesajlar (PAYLOAD_TOO_LARGE) reddediliyor', async () => {
  const { srv, url } = await startTestServer({ maxPacketBytes: 512 });
  const c = await connectClient(url);
  try {
    c.send(JSON.stringify({ type: 'net:ping', payload: { pad: 'a'.repeat(600) } }));
    const err = await c.nextMessage();
    assert.equal(err.type, 'error');
    assert.equal(err.payload.code, 'PAYLOAD_TOO_LARGE');
  } finally {
    await closeClient(c);
    await srv.close();
  }
});

test('3. Istek sinirlandirma (soket hiz limiti ve IP join limiti + TRUST_PROXY)', async () => {
  const { srv, url } = await startTestServer({
    trustProxy: true,
    maxMsgsPerSec: 5,
    maxJoinAttemptsPer10s: 2
  });
  const c1 = await connectClient(url, { headers: { 'x-forwarded-for': '203.0.113.10' } });
  const c2 = await connectClient(url, { headers: { 'x-forwarded-for': '198.51.100.20' } });
  try {
    // IP bazli join limiti
    c1.sendPacket('room:join', { roomCode: 'ABCDEF' });
    assert.equal((await c1.nextMessage()).payload.code, 'ROOM_NOT_FOUND');
    c1.sendPacket('room:join', { roomCode: 'ABCDEG' });
    assert.equal((await c1.nextMessage()).payload.code, 'ROOM_NOT_FOUND');
    c1.sendPacket('room:join', { roomCode: 'ABCDEH' });
    assert.equal((await c1.nextMessage()).payload.code, 'JOIN_RATE_LIMITED');

    // Farkli IP etkilenmemeli
    c2.sendPacket('room:join', { roomCode: 'ABCDEF' });
    assert.equal((await c2.nextMessage()).payload.code, 'ROOM_NOT_FOUND');

    // Soket mesaj hiz limiti (maxMsgsPerSec: 4)
    for (let i = 0; i < 4; i++) {
      c2.sendPacket('net:ping', { ts: i });
      assert.equal((await c2.nextMessage()).type, 'net:pong');
    }
    c2.sendPacket('net:ping', { ts: 99 });
    const rateErr = await c2.nextMessage();
    assert.equal(rateErr.type, 'error');
    assert.equal(rateErr.payload.code, 'RATE_LIMITED');
  } finally {
    await Promise.all([closeClient(c1), closeClient(c2)]);
    await srv.close();
  }
});

test('4. Oyuncu yetki kontrolleri (oda disinda hamle ve sira disi hamle reddi)', async () => {
  const { srv, url } = await startTestServer();
  const host = await connectClient(url);
  const p2 = await connectClient(url);
  try {
    // Oda disindayken oyun mesaji
    host.sendPacket('game:move', { value: 'A1' });
    assert.equal((await host.nextMessage()).payload.code, 'NOT_IN_ROOM');

    host.sendPacket('room:create', { gameId: 'echo-turn-sample' });
    const created = await host.nextMessage();
    p2.sendPacket('room:join', { roomCode: created.payload.roomCode });
    await p2.nextMessage();
    await host.nextMessage();
    await host.nextMessage(); // game:started
    await p2.nextMessage(); // game:started

    // Ilk sira p1 (host) iken p2 hamle yapmaya calisir
    p2.sendPacket('game:move', { value: 'hile' });
    const rejected = await p2.nextMessage();
    assert.equal(rejected.type, 'game:rejected');
    assert.equal(rejected.payload.reason, 'NOT_YOUR_TURN');
  } finally {
    await Promise.all([closeClient(host), closeClient(p2)]);
    await srv.close();
  }
});
