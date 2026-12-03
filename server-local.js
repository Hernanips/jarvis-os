import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function cargarEnvLocal() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

cargarEnvLocal();

process.env.LOCAL_LLM_URL = process.env.LOCAL_LLM_URL || 'http://127.0.0.1:11434';
process.env.WHISPER_URL = process.env.WHISPER_URL || 'http://127.0.0.1:11436';
process.env.LOCAL_LLM_MODEL = process.env.LOCAL_LLM_MODEL || 'qwen3.5:9b';

const { default: handler } = await import('./api/index.js');

const PORT = Number(process.env.JARVIS_PORT || 11435);
const MAX_BODY_BYTES = 25 * 1024 * 1024;

function origenPermitido(origin) {
  if (!origin) return '*';
  if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return origin;
  if (/^https:\/\/[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$/i.test(origin)) return origin;
  const extras = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (extras.includes(origin)) return origin;
  return null;
}

function aplicarCors(req, res) {
  const origin = req.headers.origin;
  const allowed = origenPermitido(origin);
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', allowed);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Google-Token, X-Google-Refresh-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function leerBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  aplicarCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;

  if (pathname === '/health') {
    const body = JSON.stringify({
      ok: true,
      service: 'jarvis-local-server',
      model: process.env.LOCAL_LLM_MODEL
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
    return;
  }

  if (pathname !== '/api' && pathname !== '/api/') {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not Found' }));
    return;
  }

  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (data) => {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(data));
    return res;
  };

  try {
    if (req.method === 'POST') {
      const raw = await leerBody(req);
      req.body = raw ? JSON.parse(raw) : {};
    }
    await handler(req, res);
  } catch (err) {
    console.error('❌ Error en server-local:', err);
    if (!res.headersSent) {
      const code = err && err.message === 'BODY_TOO_LARGE' ? 413 : 500;
      res.status(code).json({ error: (err && err.message) || 'Error interno en servidor local' });
    }
  }
});

server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 65000;

server.listen(PORT, '127.0.0.1', () => {
  console.log('🖥️ Jarvis Local Server escuchando en http://127.0.0.1:' + PORT + ' (modelo: ' + process.env.LOCAL_LLM_MODEL + ')');
});