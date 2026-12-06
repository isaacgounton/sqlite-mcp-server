import { createHash, timingSafeEqual } from 'node:crypto';
import { isIPv4 } from 'node:net';
import type { Request, Response, NextFunction } from 'express';

// Constant-time comparison. Hashing to a fixed length keeps timingSafeEqual
// from throwing on length mismatch and avoids leaking the token length.
export function tokensMatch(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

// Express middleware. When `token` is undefined, auth is disabled (pass-through).
export function bearerAuth(token: string | undefined) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!token) return next();
    const raw = req.headers['authorization'] ?? '';
    const header = Array.isArray(raw) ? raw[0] : raw;
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match || !tokensMatch(match[1], token)) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized' },
        id: null,
      });
      return;
    }
    next();
  };
}

// 127.0.0.0/8, ::1 and localhost (an IPv4-mapped 127.x address counts too).
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  const v4 = h.startsWith('::ffff:') ? h.slice(7) : h;
  return isIPv4(v4) && v4.startsWith('127.');
}

// HTTP mode fails closed: binding beyond loopback requires a token unless the
// operator explicitly opts out. Returns an error message, or null when allowed.
export function httpAuthConfigError(host: string, token: string | undefined, allowUnauthenticated: boolean): string | null {
  if (token || isLoopbackHost(host) || allowUnauthenticated) return null;
  return `Refusing to start: HOST=${host} is not a loopback address and MCP_AUTH_TOKEN is not set. ` +
    'Set MCP_AUTH_TOKEN (e.g. $(openssl rand -hex 32)), bind to 127.0.0.1, or set ' +
    'MCP_ALLOW_UNAUTHENTICATED=1 if an authenticating proxy sits in front. See SECURITY.md';
}
