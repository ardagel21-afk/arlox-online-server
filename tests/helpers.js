'use strict';

const http = require('http');
const { WebSocket } = require('ws');
const { createArloxServer } = require('../src/core/arlox-core');
const echoTurnSampleModule = require('../src/games/echo-turn-sample');

async function startTestServer(options = {}) {
  const srv = createArloxServer({
    host: '127.0.0.1',
    port: 0,
    silent: true,
    games: options.games !== undefined ? options.games : [echoTurnSampleModule],
    ...options
  });
  await srv.start();
  const addr = srv.getAddress();
  return {
    srv,
    url: `ws://${addr.address}:${addr.port}`,
    httpUrl: `http://${addr.address}:${addr.port}`
  };
}

function connectClient(url, wsOptions = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, wsOptions);
    const queue = [];
    const waiters = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString('utf8'));
      if (waiters.length > 0) {
        const next = waiters.shift();
        next.resolve(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.nextMessage = (timeoutMs = 2000) => {
      if (queue.length > 0) {
        return Promise.resolve(queue.shift());
      }
      return new Promise((res, rej) => {
        const wrappedResolve = (val) => {
          clearTimeout(timer);
          res(val);
        };
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === wrappedResolve);
          if (idx !== -1) waiters.splice(idx, 1);
          rej(new Error('Timed out waiting for WebSocket message'));
        }, timeoutMs);
        waiters.push({ resolve: wrappedResolve });
      });
    };

    ws.sendPacket = (type, payload = {}, seq) => {
      const msg = { type, payload };
      if (seq !== undefined) msg.seq = seq;
      ws.send(JSON.stringify(msg));
    };

    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

function closeClient(ws) {
  return new Promise((resolve) => {
    if (!ws || ws.readyState === WebSocket.CLOSED) return resolve();
    ws.once('close', resolve);
    ws.close();
  });
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        resolve({ status: res.statusCode, json: JSON.parse(body) });
      });
    }).on('error', reject);
  });
}

module.exports = {
  startTestServer,
  connectClient,
  closeClient,
  httpGetJson
};
