export interface WechatPayEnv {
  WECHAT_PAY_MCH_ID?: string;
  WECHAT_PAY_SERIAL_NO?: string;
  WECHAT_PAY_PRIVATE_KEY?: string;
  WECHAT_PAY_APIV3_KEY?: string;
  WECHAT_PAY_APP_ID?: string;
  WECHAT_PAY_NOTIFY_URL?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function isWechatPayConfigured(env: WechatPayEnv): boolean {
  return Boolean(
    env.WECHAT_PAY_MCH_ID?.trim() &&
      env.WECHAT_PAY_SERIAL_NO?.trim() &&
      env.WECHAT_PAY_PRIVATE_KEY?.trim() &&
      env.WECHAT_PAY_APIV3_KEY?.trim() &&
      env.WECHAT_PAY_APP_ID?.trim()
  );
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem.replace(/\\n/g, '\n');
  const b64 = normalized
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomNonce(len = 16): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function buildAuthorizationHeader(
  env: WechatPayEnv,
  method: string,
  canonicalUrl: string,
  body: string
): Promise<string> {
  const mchId = env.WECHAT_PAY_MCH_ID!.trim();
  const serialNo = env.WECHAT_PAY_SERIAL_NO!.trim();
  const privateKeyPem = env.WECHAT_PAY_PRIVATE_KEY!.trim();

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonceStr = randomNonce(16);
  const message = `${method.toUpperCase()}\n${canonicalUrl}\n${timestamp}\n${nonceStr}\n${body}\n`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    encoder.encode(message)
  );
  const signature = arrayBufferToBase64(signatureBuffer);

  return `WECHATPAY2-SHA256-RSA2048 mchid="${mchId}",nonce_str="${nonceStr}",signature="${signature}",timestamp="${timestamp}",serial_no="${serialNo}"`;
}

export async function createNativePayOrder(
  env: WechatPayEnv,
  params: {
    outTradeNo: string;
    description: string;
    amountFen: number;
    notifyUrl: string;
  }
): Promise<{ codeUrl: string }> {
  const canonicalUrl = '/v3/pay/transactions/native';
  const payload = JSON.stringify({
    appid: env.WECHAT_PAY_APP_ID!.trim(),
    mchid: env.WECHAT_PAY_MCH_ID!.trim(),
    description: params.description,
    out_trade_no: params.outTradeNo,
    notify_url: params.notifyUrl,
    amount: {
      total: params.amountFen,
      currency: 'CNY',
    },
  });

  const authorization = await buildAuthorizationHeader(env, 'POST', canonicalUrl, payload);
  const resp = await fetch(`https://api.mch.weixin.qq.com${canonicalUrl}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: authorization,
      'User-Agent': 'VoxTrim-Cloud/1.0',
    },
    body: payload,
  });

  const data = (await resp.json().catch(() => ({}))) as {
    code_url?: string;
    message?: string;
    code?: string;
  };
  if (!resp.ok || !data.code_url) {
    throw new Error(data.message || data.code || `微信下单失败 (${resp.status})`);
  }

  return { codeUrl: data.code_url };
}

export async function queryWechatPayOrder(
  env: WechatPayEnv,
  outTradeNo: string
): Promise<{
  tradeState: string;
  transactionId: string;
  successTime: string;
}> {
  const mchId = env.WECHAT_PAY_MCH_ID!.trim();
  const canonicalUrl = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(mchId)}`;
  const authorization = await buildAuthorizationHeader(env, 'GET', canonicalUrl, '');

  const resp = await fetch(`https://api.mch.weixin.qq.com${canonicalUrl}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: authorization,
      'User-Agent': 'VoxTrim-Cloud/1.0',
    },
  });

  const data = (await resp.json().catch(() => ({}))) as {
    trade_state?: string;
    transaction_id?: string;
    success_time?: string;
    message?: string;
    code?: string;
  };
  if (!resp.ok) {
    throw new Error(data.message || data.code || `微信查单失败 (${resp.status})`);
  }

  return {
    tradeState: String(data.trade_state || 'NOTPAY'),
    transactionId: String(data.transaction_id || ''),
    successTime: String(data.success_time || ''),
  };
}

export async function decryptWechatPayResource(
  apiV3Key: string,
  resource: {
    ciphertext: string;
    nonce: string;
    associated_data?: string;
  }
): Promise<{
  out_trade_no?: string;
  transaction_id?: string;
  trade_state?: string;
  success_time?: string;
  amount?: { total?: number };
}> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(apiV3Key.trim()),
    'AES-GCM',
    false,
    ['decrypt']
  );

  const decrypted = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: encoder.encode(resource.nonce),
      additionalData: resource.associated_data
        ? encoder.encode(resource.associated_data)
        : new Uint8Array(0),
    },
    key,
    base64ToUint8Array(resource.ciphertext)
  );

  return JSON.parse(decoder.decode(decrypted)) as {
    out_trade_no?: string;
    transaction_id?: string;
    trade_state?: string;
    success_time?: string;
    amount?: { total?: number };
  };
}
