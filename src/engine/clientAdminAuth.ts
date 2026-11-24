import { invoke } from '@tauri-apps/api/core';

export interface ClientAdminConfig {
  version: 1;
  initialized: boolean;
  adminName: string;
  passcodeHash: string;
  salt: string;
  allowedWechatOpenIds: string[];
  updatedAt: number;
}

const BROWSER_STORAGE_KEY = 'tapwave_client_admin_config_v1';

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export function createDefaultClientAdminConfig(): ClientAdminConfig {
  return {
    version: 1,
    initialized: false,
    adminName: '客户端管理员',
    passcodeHash: '',
    salt: '',
    allowedWechatOpenIds: [],
    updatedAt: 0,
  };
}

export function normalizeClientAdminConfig(raw: unknown): ClientAdminConfig {
  const def = createDefaultClientAdminConfig();
  if (!raw || typeof raw !== 'object') {
    return def;
  }
  const obj = raw as Partial<ClientAdminConfig>;
  const passcodeHash = typeof obj.passcodeHash === 'string' ? obj.passcodeHash.trim() : '';
  const salt = typeof obj.salt === 'string' ? obj.salt.trim() : '';
  const initialized = Boolean(obj.initialized && passcodeHash && salt);
  const adminName =
    typeof obj.adminName === 'string' && obj.adminName.trim()
      ? obj.adminName.trim().slice(0, 32)
      : def.adminName;
  const allowedWechatOpenIds = Array.isArray(obj.allowedWechatOpenIds)
    ? Array.from(
        new Set(
          obj.allowedWechatOpenIds
            .map((id) => (typeof id === 'string' ? id.trim() : ''))
            .filter(Boolean)
        )
      )
    : [];
  const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0;

  return {
    version: 1,
    initialized,
    adminName,
    passcodeHash,
    salt,
    allowedWechatOpenIds,
    updatedAt,
  };
}

export function generateSalt(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Pure JS SHA-256 fallback when crypto.subtle is unavailable (e.g. non-secure context)
function sha256FallbackHex(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(utf8);
  padded[utf8.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((x) => x.toString(16).padStart(8, '0'))
    .join('');
}

export async function hashPasscode(passcode: string, salt: string): Promise<string> {
  const material = `tapwave-admin-v1:${salt}:${passcode}`;
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const encoded = new TextEncoder().encode(material);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256FallbackHex(material);
}

export async function setupClientAdminPasscode(
  prev: ClientAdminConfig,
  passcode: string,
  options?: { adminName?: string; bindWechatOpenId?: string }
): Promise<ClientAdminConfig> {
  const cleanPass = passcode.trim();
  if (cleanPass.length < 6) {
    throw new Error('管理员口令至少需要 6 个字符');
  }
  const salt = generateSalt();
  const passcodeHash = await hashPasscode(cleanPass, salt);
  const nextOpenIds = [...prev.allowedWechatOpenIds];
  const bindId = options?.bindWechatOpenId?.trim();
  if (bindId && !nextOpenIds.includes(bindId)) {
    nextOpenIds.push(bindId);
  }
  const adminName = options?.adminName?.trim() || prev.adminName || '客户端管理员';
  return normalizeClientAdminConfig({
    ...prev,
    version: 1,
    initialized: true,
    adminName,
    passcodeHash,
    salt,
    allowedWechatOpenIds: nextOpenIds,
    updatedAt: Date.now(),
  });
}

export async function verifyClientAdminPasscode(
  config: ClientAdminConfig,
  passcode: string
): Promise<boolean> {
  if (!config.initialized || !config.passcodeHash || !config.salt) {
    return false;
  }
  const cleanPass = passcode.trim();
  if (!cleanPass) return false;
  const candidate = await hashPasscode(cleanPass, config.salt);
  return candidate === config.passcodeHash;
}

export function isWechatUserClientAdmin(
  config: ClientAdminConfig,
  openId?: string | null
): boolean {
  if (!config.initialized || !openId) return false;
  const clean = openId.trim();
  if (!clean) return false;
  return config.allowedWechatOpenIds.includes(clean);
}

export function canAccessAiUsagePage(isAdminSessionActive: boolean): boolean {
  return isAdminSessionActive === true;
}

export async function loadClientAdminConfig(): Promise<ClientAdminConfig> {
  if (isTauriRuntime()) {
    try {
      const raw = await invoke<string>('load_client_admin_config');
      if (!raw || !raw.trim() || raw.trim() === '{}') {
        return createDefaultClientAdminConfig();
      }
      return normalizeClientAdminConfig(JSON.parse(raw));
    } catch {
      return createDefaultClientAdminConfig();
    }
  }
  try {
    const raw = window.localStorage.getItem(BROWSER_STORAGE_KEY);
    if (!raw) return createDefaultClientAdminConfig();
    return normalizeClientAdminConfig(JSON.parse(raw));
  } catch {
    return createDefaultClientAdminConfig();
  }
}

export async function saveClientAdminConfig(config: ClientAdminConfig): Promise<void> {
  const normalized = normalizeClientAdminConfig(config);
  const serialized = JSON.stringify(normalized, null, 2);
  if (isTauriRuntime()) {
    await invoke<string>('save_client_admin_config', { configJson: serialized });
    return;
  }
  window.localStorage.setItem(BROWSER_STORAGE_KEY, serialized);
}
