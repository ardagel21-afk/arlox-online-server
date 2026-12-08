'use strict';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;

const DEFAULTS = {
  host: '127.0.0.1',
  publicHost: '0.0.0.0',
  port: 3001,
  trustProxy: false,
  heartbeatIntervalMs: 15000,
  reconnectGraceMs: 15000,
  roomIdleTtlMs: 10 * 60 * 1000,
  cleanupIntervalMs: 30 * 1000,
  maxPacketBytes: 4096,
  maxWsPayloadBytes: 16384,
  maxMsgsPerSec: 90,
  maxJoinAttemptsPer10s: 8,
  maxConnectionsPerIp: 20,
  maxRoomsPerIp: 5,
  maxBufferedBytes: 64 * 1024
};

function parsePositiveInt(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

function parsePort(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  return Number.isInteger(num) && num >= 0 && num <= 65535 ? num : fallback;
}

function resolveConfig(options = {}) {
  const envPort = process.env.PORT !== undefined && process.env.PORT !== ''
    ? parsePort(process.env.PORT, DEFAULTS.port)
    : undefined;

  const host = options.host
    || process.env.HOST
    || (process.env.PORT ? DEFAULTS.publicHost : DEFAULTS.host);

  const port = options.port !== undefined
    ? parsePort(options.port, DEFAULTS.port)
    : (envPort !== undefined ? envPort : DEFAULTS.port);

  const trustProxy = options.trustProxy !== undefined
    ? Boolean(options.trustProxy)
    : (process.env.TRUST_PROXY === 'true'
      || (process.env.TRUST_PROXY !== 'false' && Boolean(process.env.PORT)));

  return {
    host,
    port,
    trustProxy,
    heartbeatIntervalMs: parsePositiveInt(
      options.heartbeatIntervalMs ?? process.env.HEARTBEAT_INTERVAL_MS,
      DEFAULTS.heartbeatIntervalMs
    ),
    reconnectGraceMs: parsePositiveInt(
      options.reconnectGraceMs ?? process.env.RECONNECT_GRACE_MS,
      DEFAULTS.reconnectGraceMs
    ),
    roomIdleTtlMs: parsePositiveInt(
      options.roomIdleTtlMs ?? process.env.ROOM_IDLE_TTL_MS,
      DEFAULTS.roomIdleTtlMs
    ),
    cleanupIntervalMs: parsePositiveInt(
      options.cleanupIntervalMs ?? process.env.CLEANUP_INTERVAL_MS,
      DEFAULTS.cleanupIntervalMs
    ),
    maxPacketBytes: parsePositiveInt(
      options.maxPacketBytes ?? process.env.MAX_PACKET_BYTES,
      DEFAULTS.maxPacketBytes
    ),
    maxWsPayloadBytes: parsePositiveInt(
      options.maxWsPayloadBytes,
      DEFAULTS.maxWsPayloadBytes
    ),
    maxMsgsPerSec: parsePositiveInt(
      options.maxMsgsPerSec ?? process.env.MAX_MSGS_PER_SEC,
      DEFAULTS.maxMsgsPerSec
    ),
    maxJoinAttemptsPer10s: parsePositiveInt(
      options.maxJoinAttemptsPer10s ?? process.env.MAX_JOIN_ATTEMPTS_PER_10S,
      DEFAULTS.maxJoinAttemptsPer10s
    ),
    maxConnectionsPerIp: parsePositiveInt(
      options.maxConnectionsPerIp ?? process.env.MAX_CONNECTIONS_PER_IP,
      DEFAULTS.maxConnectionsPerIp
    ),
    maxRoomsPerIp: parsePositiveInt(
      options.maxRoomsPerIp ?? process.env.MAX_ROOMS_PER_IP,
      DEFAULTS.maxRoomsPerIp
    ),
    maxBufferedBytes: parsePositiveInt(
      options.maxBufferedBytes,
      DEFAULTS.maxBufferedBytes
    )
  };
}

module.exports = {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  DEFAULTS,
  resolveConfig
};
