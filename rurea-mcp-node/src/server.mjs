import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';

import { createWorkspaceTools } from './tools.mjs';

export const PROTOCOL_VERSION = '2025-03-26';
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function sha256Buf(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function timingSafeBearerMatch(authHeader, expectedToken) {
  if (!expectedToken) return true;
  if (typeof authHeader !== 'string') return false;
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const actual = m[1].trim();
  if (!actual) return false;
  return crypto.timingSafeEqual(sha256Buf(actual), sha256Buf(expectedToken));
}

function redactToken(text, token) {
  const raw = String(text ?? '');
  if (!token || !token.trim()) return raw;
  return raw.split(token.trim()).join('[redacted]');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        const err = new Error('Request body exceeds 1 MiB limit');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Malformed JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function prefersSseOnly(acceptHeader) {
  const clean = String(acceptHeader ?? '').toLowerCase();
  return clean.includes('text/event-stream') && !clean.includes('application/json');
}

function sendRpc(req, res, statusCode, payload) {
  const serialized = JSON.stringify(payload);
  if (prefersSseOnly(req.headers.accept)) {
    res.writeHead(statusCode, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
    });
    res.end(`event: message\ndata: ${serialized}\n\n`);
    return;
  }
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(serialized);
}

export function detectLanAddresses() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (!info.address || info.address.startsWith('169.254.')) continue;
      candidates.push(info.address);
    }
  }
  const rank = (ip) => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return 2;
    if (/^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(ip)) return 3;
    return 4;
  };
  return [...new Set(candidates)].sort((a, b) => rank(a) - rank(b));
}

export function buildPairingUri({ name, url, token, allowLanHttp }) {
  const params = new URLSearchParams();
  if (name && String(name).trim()) params.set('name', String(name).trim());
  params.set('url', String(url).trim());
  if (token && String(token).trim()) params.set('token', String(token).trim());
  params.set('lan', allowLanHttp ? '1' : '0');
  return `rurea-mcp://connect?${params.toString()}`;
}

export function createMcpNodeServer(options) {
  const {
    workspaceRoot,
    host = '127.0.0.1',
    port = 3098,
    name = os.hostname() || 'PC-Node',
    authToken = crypto.randomBytes(24).toString('base64url'),
    readOnly = false,
    maxSessions = 64,
  } = options || {};

  if (!workspaceRoot) {
    throw new Error('workspaceRoot is required');
  }

  const toolHost = createWorkspaceTools({
    workspaceRoot,
    readOnly,
    redactSecret: authToken,
  });
  const sessions = new Map();

  const server = http.createServer(async (req, res) => {
    const reqUrl = String(req.url || '/');
    const pathname = reqUrl.split('?')[0];

    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          ok: true,
          service: 'rurea-mcp-node',
          protocolVersion: PROTOCOL_VERSION,
          mode: readOnly ? 'read-only' : 'read-write',
        }),
      );
      return;
    }

    if (pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    if (!timingSafeBearerMatch(req.headers.authorization, authToken)) {
      res.writeHead(401, {
        'Content-Type': 'application/json; charset=utf-8',
        'WWW-Authenticate': 'Bearer realm="rurea-mcp-node"',
      });
      res.end(JSON.stringify({ error: 'Unauthorized: invalid or missing Bearer token' }));
      return;
    }

    if (req.method === 'DELETE') {
      const sid = String(req.headers['mcp-session-id'] || '').trim();
      if (sid) sessions.delete(sid);
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(405, {
        'Content-Type': 'application/json; charset=utf-8',
        Allow: 'POST, DELETE',
      });
      res.end(JSON.stringify({ error: 'Use POST /mcp for Streamable HTTP requests' }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    let msg;
    try {
      msg = await readJsonBody(req);
    } catch (err) {
      const code = err && typeof err.statusCode === 'number' ? err.statusCode : 400;
      sendRpc(req, res, code, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: err instanceof Error ? err.message : 'Invalid JSON' },
      });
      return;
    }

    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
      sendRpc(req, res, 400, {
        jsonrpc: '2.0',
        id: msg && !Array.isArray(msg) && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request object' },
      });
      return;
    }

    const rpcId = msg.id !== undefined ? msg.id : null;
    const isNotification = msg.id === undefined || msg.method.startsWith('notifications/');
    const headerSessionId = String(req.headers['mcp-session-id'] || '').trim();

    if (msg.method === 'initialize') {
      const sid = crypto.randomUUID();
      if (sessions.size >= maxSessions) {
        const oldest = sessions.keys().next().value;
        if (oldest) sessions.delete(oldest);
      }
      sessions.set(sid, { createdAt: Date.now(), lastSeenAt: Date.now() });
      res.setHeader('Mcp-Session-Id', sid);
      sendRpc(req, res, 200, {
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'rurea-mcp-node',
            version: '0.1.0',
          },
        },
      });
      return;
    }

    if (msg.method === 'notifications/initialized' || isNotification) {
      res.writeHead(202);
      res.end();
      return;
    }

    if (headerSessionId) {
      const active = sessions.get(headerSessionId);
      if (!active) {
        sendRpc(req, res, 404, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32001, message: 'MCP session expired or unknown; re-initialize required' },
        });
        return;
      }
      active.lastSeenAt = Date.now();
    }

    if (msg.method === 'ping') {
      sendRpc(req, res, 200, { jsonrpc: '2.0', id: rpcId, result: {} });
      return;
    }

    if (msg.method === 'tools/list') {
      sendRpc(req, res, 200, {
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          tools: toolHost.listTools(),
        },
      });
      return;
    }

    if (msg.method === 'tools/call') {
      const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
      const toolName = typeof params.name === 'string' ? params.name.trim() : '';
      if (!toolName) {
        sendRpc(req, res, 200, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32602, message: 'Missing tool name in tools/call' },
        });
        return;
      }
      const outcome = toolHost.callTool(toolName, params.arguments || {});
      sendRpc(req, res, 200, {
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          content: [{ type: 'text', text: redactToken(outcome.text, authToken) }],
          isError: Boolean(outcome.isError),
        },
      });
      return;
    }

    sendRpc(req, res, 200, {
      jsonrpc: '2.0',
      id: rpcId,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    });
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve({
          host,
          port: actualPort,
          name,
          authToken,
          readOnly,
          toolCount: toolHost.listTools().length,
        });
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      sessions.clear();
      server.close(() => resolve());
    });
  }

  return { server, start, close, toolHost, sessions };
}
