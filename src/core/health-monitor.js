'use strict';

function createHealthHandler(deps) {
  const { roomManager, connectionManager, gameRegistry, isShuttingDown } = deps;

  return function handleHttpRequest(req, res) {
    const urlPath = (req.url || '/').split('?')[0];

    if ((req.method === 'GET' || req.method === 'HEAD') && (urlPath === '/' || urlPath === '/health' || urlPath === '/ready')) {
      const shuttingDown = Boolean(isShuttingDown());
      if (urlPath === '/ready' && shuttingDown) {
        res.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify({
          ok: false,
          service: 'arlox-online-server',
          status: 'shutting_down'
        }));
        return;
      }

      const mem = process.memoryUsage();
      const payload = JSON.stringify({
        ok: true,
        service: 'arlox-online-server',
        status: shuttingDown ? 'shutting_down' : 'healthy',
        uptimeSec: Math.floor(process.uptime()),
        connections: connectionManager.getActiveCount(),
        activeRooms: roomManager.getRoomCount(),
        games: gameRegistry.listGameIds(),
        memoryMb: {
          rss: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
          heapUsed: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10
        }
      });

      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(payload);
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
  };
}

module.exports = {
  createHealthHandler
};
