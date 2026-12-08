'use strict';

const { createArloxServer } = require('./core/arlox-core');
const echoTurnSampleModule = require('./games/echo-turn-sample');
const realtimeRelaySampleModule = require('./games/realtime-relay-sample');
const haxball1v1Module = require('./games/haxball-1v1');

if (require.main === module) {
  const srv = createArloxServer({
    games: [echoTurnSampleModule, realtimeRelaySampleModule, haxball1v1Module]
  });

  srv.start().then((addr) => {
    console.log(`[arlox-online] Listening on http://${addr.address}:${addr.port} (WS/WSS ready, health: /health)`);
  }).catch((err) => {
    console.error('[arlox-online] Failed to start server:', err);
    process.exit(1);
  });

  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[arlox-online] Received ${signal}, shutting down gracefully...`);
    const forceTimer = setTimeout(() => process.exit(0), 3000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
    srv.close().then(() => process.exit(0));
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = {
  createArloxServer
};
