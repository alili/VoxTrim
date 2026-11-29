const encoder = new TextEncoder();

function base64UrlEncode(data: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < data.length; i += 1) {
    binary += String.fromCharCode(data[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export interface AdminTokenPayload {
  sub: string;
  role: 'admin' | 'user' | 'share_access';
  exp: number;
}

export async function signToken(
  sub: string,
  role: 'admin' | 'user' | 'share_access',
  secret: string,
  ttlSec = 86400 * 7
): Promise<string> {
  const payload: AdminTokenPayload = {
    sub,
    role,
    exp: Math.floor(Date.now() / 1000) + ttlSec,
  };
  const headerB64 = base64UrlEncode(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function signAdminToken(username: string, secret: string, ttlSec = 86400 * 7): Promise<string> {
  return signToken(username, 'admin', secret, ttlSec);
}

export async function verifyAdminToken(token: string, secret: string): Promise<AdminTokenPayload | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const key = await importHmacKey(secret);
    const sigBytes = base64UrlDecode(sigB64);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes,
      encoder.encode(`${headerB64}.${payloadB64}`)
    );
    if (!valid) return null;
    const payloadJson = new TextDecoder().decode(base64UrlDecode(payloadB64));
    const payload = JSON.parse(payloadJson) as AdminTokenPayload;
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export interface PublicUser {
  id: string;
  email?: string;
  emailVerified: boolean;
  hasPassword: boolean;
  githubLogin?: string;
  nickname: string;
  avatarUrl: string;
  authProvider: 'github' | 'email';
  createdAt?: string;
  lastLoginAt?: string;
}

export function mapUserRow(row: Record<string, unknown>): PublicUser {
  return {
    id: String(row.id),
    email: row.email ? String(row.email) : undefined,
    emailVerified: Number(row.email_verified ?? 0) === 1,
    hasPassword: Boolean(row.password_hash && String(row.password_hash).trim().length > 0),
    githubLogin: row.github_login ? String(row.github_login) : undefined,
    nickname: String(row.nickname || '声裁用户'),
    avatarUrl: String(row.avatar_url || ''),
    authProvider: row.auth_provider === 'github' ? 'github' : 'email',
    createdAt: row.created_at ? String(row.created_at) : undefined,
    lastLoginAt: row.last_login_at ? String(row.last_login_at) : undefined,
  };
}

export async function ensureAuthTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE,
        email_verified INTEGER NOT NULL DEFAULT 0,
        password_hash TEXT DEFAULT '',
        github_id TEXT UNIQUE,
        github_login TEXT DEFAULT '',
        nickname TEXT NOT NULL DEFAULT '声裁用户',
        avatar_url TEXT DEFAULT '',
        auth_provider TEXT NOT NULL DEFAULT 'email',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS auth_sessions (
        state TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'pending',
        mode TEXT NOT NULL DEFAULT 'login',
        bind_user_id TEXT DEFAULT '',
        token TEXT DEFAULT '',
        user_json TEXT DEFAULT '',
        error_message TEXT DEFAULT '',
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at)`),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS email_verification_codes (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        purpose TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        user_id TEXT DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 0,
        used INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_verification_codes(email, purpose, created_at)`
    ),
  ]);

  // 兼容已部署的旧版 D1 表结构，幂等补充新增列
  const migrations = [
    `ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE auth_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'login'`,
    `ALTER TABLE auth_sessions ADD COLUMN bind_user_id TEXT DEFAULT ''`,
  ];
  for (const sql of migrations) {
    try {
      await db.prepare(sql).run();
    } catch {
      // ignore duplicate column errors
    }
  }
}

export type EmailCodePurpose = 'register' | 'reset_password' | 'bind_email' | 'verify_email';

export function generateNumericCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const num = 100000 + (buf[0] % 900000);
  return String(num);
}

export async function hashVerificationCode(
  email: string,
  purpose: EmailCodePurpose,
  code: string,
  secret: string
): Promise<string> {
  const raw = `${email.trim().toLowerCase()}:${purpose}:${code.trim()}:${secret}`;
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(raw));
  return toHex(new Uint8Array(digest));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(hex.length / 2);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const iterations = 100000;
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${iterations}$${toHex(salt)}$${toHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  try {
    const parts = storedHash.split('$');
    if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
    const iterations = Number(parts[1]);
    const salt = fromHex(parts[2]);
    const expectedHex = parts[3];
    if (!Number.isFinite(iterations) || iterations <= 0 || !expectedHex) return false;

    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      encoder.encode(password),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derived = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    const actualHex = toHex(new Uint8Array(derived));
    if (actualHex.length !== expectedHex.length) return false;
    let diff = 0;
    for (let i = 0; i < actualHex.length; i += 1) {
      diff |= actualHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}
