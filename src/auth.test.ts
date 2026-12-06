import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { tokensMatch, isLoopbackHost, httpAuthConfigError } from './auth.js';

test('tokensMatch accepts identical tokens', () => {
  assert.equal(tokensMatch('s3cret-token', 's3cret-token'), true);
});

test('tokensMatch rejects different tokens', () => {
  assert.equal(tokensMatch('wrong', 's3cret-token'), false);
  assert.equal(tokensMatch('', 's3cret-token'), false);
  assert.equal(tokensMatch('s3cret-token', 's3cret-token-extra'), false);
});

test('isLoopbackHost recognises loopback addresses only', () => {
  for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', '::1', '[::1]', '::ffff:127.0.0.1']) {
    assert.equal(isLoopbackHost(h), true, h);
  }
  for (const h of ['0.0.0.0', '::', '192.168.1.10', '10.0.0.1', 'example.com', '127.example.com', '128.0.0.1', '']) {
    assert.equal(isLoopbackHost(h), false, h);
  }
});

test('httpAuthConfigError fails closed off loopback without a token', () => {
  assert.match(httpAuthConfigError('0.0.0.0', undefined, false) ?? '', /MCP_AUTH_TOKEN/);
  assert.equal(httpAuthConfigError('0.0.0.0', 'tok', false), null);
  assert.equal(httpAuthConfigError('0.0.0.0', undefined, true), null);
  assert.equal(httpAuthConfigError('127.0.0.1', undefined, false), null);
});

// --- Startup checks against the real server process ---
const entry = fileURLToPath(new URL('./index.js', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    }).on('error', reject);
  });
}

type Started = { child: ChildProcess; stderr: string; code: number | null; listening: boolean };

// Starts `index.js --http` and resolves once it is listening or has exited.
async function startHttp(env: Record<string, string>): Promise<Started & { port: number }> {
  const port = await freePort();
  const base = { ...process.env };
  delete base.MCP_AUTH_TOKEN;
  delete base.MCP_ALLOW_UNAUTHENTICATED;
  delete base.SQLITE_DB_PATH;
  const child = spawn(process.execPath, [entry, '--http'], {
    env: { ...base, PORT: String(port), ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const result: Started = { child, stderr: '', code: null, listening: false };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timeout; stderr: ${result.stderr}`)); }, 10_000);
    child.stderr!.on('data', (d) => {
      result.stderr += d;
      if (result.stderr.includes('Auth:')) { result.listening = true; clearTimeout(timer); resolve(); }
    });
    child.on('exit', (code) => { result.code = code; clearTimeout(timer); resolve(); });
  });
  return { ...result, port };
}

function stop(s: Started): Promise<void> {
  if (s.child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => { s.child.on('exit', () => resolve()); s.child.kill(); });
}

const initialize = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } },
};

function postMcp(port: number, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(initialize),
  });
}

test('startup refuses a non-loopback HOST without MCP_AUTH_TOKEN', async () => {
  const s = await startHttp({ HOST: '0.0.0.0' });
  assert.equal(s.listening, false);
  assert.equal(s.code, 1);
  assert.match(s.stderr, /Refusing to start/);
});

test('startup allows a non-loopback HOST with a token; /mcp requires it', async () => {
  const s = await startHttp({ HOST: '0.0.0.0', MCP_AUTH_TOKEN: 'test-token' });
  try {
    assert.equal(s.listening, true, s.stderr);
    assert.equal((await postMcp(s.port)).status, 401);
    assert.equal((await postMcp(s.port, { authorization: 'Bearer wrong' })).status, 401);
    const okRes = await postMcp(s.port, { authorization: 'Bearer test-token' });
    assert.equal(okRes.status, 200);
    await okRes.body?.cancel();
  } finally {
    await stop(s);
  }
});

test('startup allows a non-loopback HOST without a token only with the explicit opt-out, and warns', async () => {
  const s = await startHttp({ HOST: '0.0.0.0', MCP_ALLOW_UNAUTHENTICATED: '1' });
  try {
    assert.equal(s.listening, true, s.stderr);
    assert.match(s.stderr, /WARNING: MCP_ALLOW_UNAUTHENTICATED=1/);
  } finally {
    await stop(s);
  }
});

test('startup on loopback without a token still works', async () => {
  const s = await startHttp({ HOST: '127.0.0.1' });
  try {
    assert.equal(s.listening, true, s.stderr);
  } finally {
    await stop(s);
  }
});
