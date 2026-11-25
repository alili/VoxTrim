export interface SmtpSocketLike {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  opened?: Promise<unknown>;
  close: () => Promise<void> | void;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export function base64EncodeUtf8(input: string): string {
  const bytes = utf8Encoder.encode(input);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function wrapBase64Lines(b64: string, lineLength = 76): string {
  if (!b64) return '';
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += lineLength) {
    lines.push(b64.slice(i, i + lineLength));
  }
  return lines.join('\r\n');
}

function encodeRfc2047Subject(text: string): string {
  return `=?UTF-8?B?${base64EncodeUtf8(text)}?=`;
}

function sanitizeHeaderAddr(addr: string): string {
  return addr.replace(/[\r\n<>]/g, '').trim();
}

export function buildMimeEmailMessage(params: {
  fromName: string;
  fromEmail: string;
  toEmail: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}): string {
  const fromEmail = sanitizeHeaderAddr(params.fromEmail);
  const toEmail = sanitizeHeaderAddr(params.toEmail);
  const fromName = params.fromName.replace(/[\r\n]/g, '').trim() || fromEmail;
  const domainPart = fromEmail.split('@')[1] || 'voxtrim.pages.dev';
  const randHex = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  const boundary = `vx_alt_${Date.now().toString(36)}_${randHex}`;
  const messageId = `<${Date.now()}.${randHex}@${domainPart}>`;

  const textB64 = wrapBase64Lines(base64EncodeUtf8(params.textBody));
  const htmlB64 = wrapBase64Lines(base64EncodeUtf8(params.htmlBody));

  const lines = [
    `From: ${encodeRfc2047Subject(fromName)} <${fromEmail}>`,
    `To: <${toEmail}>`,
    `Subject: ${encodeRfc2047Subject(params.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    textB64,
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset="UTF-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    htmlB64,
    ``,
    `--${boundary}--`,
    ``,
  ];
  return lines.join('\r\n');
}

function dotStuffSmtpBody(rawMessage: string): string {
  return rawMessage
    .replace(/\r?\n/g, '\r\n')
    .replace(/^\./gm, '..');
}

export async function sendMailOverSmtpSocket(
  socket: SmtpSocketLike,
  params: {
    ehloHost: string;
    username: string;
    password: string;
    fromName: string;
    fromEmail: string;
    toEmail: string;
    subject: string;
    textBody: string;
    htmlBody: string;
  }
): Promise<void> {
  if (socket.opened) {
    await socket.opened;
  }

  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let buffer = '';

  const readReply = async (): Promise<{ code: number; text: string }> => {
    const lines: string[] = [];
    while (true) {
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx === -1) {
        const { value, done } = await reader.read();
        if (done) {
          throw new Error(`SMTP 连接意外断开${lines.length ? `: ${lines.join(' | ')}` : ''}`);
        }
        buffer += utf8Decoder.decode(value, { stream: true });
        newlineIdx = buffer.indexOf('\n');
      }
      const line = buffer.slice(0, newlineIdx).replace(/\r$/, '');
      buffer = buffer.slice(newlineIdx + 1);
      if (!line) continue;
      lines.push(line);
      // 标准 SMTP 多行响应：前几行是 "250-..."，最后一行是 "250 ..."
      if (/^\d{3} /.test(line)) {
        const code = Number(line.slice(0, 3));
        return { code, text: lines.join('\n') };
      }
    }
  };

  const sendCommand = async (cmd: string, expectedCodes: number[]): Promise<{ code: number; text: string }> => {
    await writer.write(utf8Encoder.encode(`${cmd}\r\n`));
    const reply = await readReply();
    if (!expectedCodes.includes(reply.code)) {
      throw new Error(`SMTP 命令失败 (${reply.code}): ${reply.text}`);
    }
    return reply;
  };

  try {
    const greeting = await readReply();
    if (greeting.code !== 220) {
      throw new Error(`SMTP 握手失败 (${greeting.code}): ${greeting.text}`);
    }

    const ehloHost = params.ehloHost.replace(/[\r\n\s]/g, '') || 'voxtrim.pages.dev';
    await sendCommand(`EHLO ${ehloHost}`, [250]);
    await sendCommand('AUTH LOGIN', [334]);
    await sendCommand(base64EncodeUtf8(params.username.trim()), [334]);
    await sendCommand(base64EncodeUtf8(params.password), [235]);

    const fromEmail = sanitizeHeaderAddr(params.fromEmail);
    const toEmail = sanitizeHeaderAddr(params.toEmail);
    await sendCommand(`MAIL FROM:<${fromEmail}>`, [250]);
    await sendCommand(`RCPT TO:<${toEmail}>`, [250, 251]);
    await sendCommand('DATA', [354]);

    const mime = buildMimeEmailMessage({
      fromName: params.fromName,
      fromEmail,
      toEmail,
      subject: params.subject,
      textBody: params.textBody,
      htmlBody: params.htmlBody,
    });
    const stuffed = dotStuffSmtpBody(mime);
    const payload = stuffed.endsWith('\r\n') ? `${stuffed}.\r\n` : `${stuffed}\r\n.\r\n`;
    await writer.write(utf8Encoder.encode(payload));

    const dataReply = await readReply();
    if (dataReply.code !== 250) {
      throw new Error(`SMTP 邮件投递失败 (${dataReply.code}): ${dataReply.text}`);
    }

    try {
      await writer.write(utf8Encoder.encode('QUIT\r\n'));
    } catch {
      // ignore quit errors
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
    try {
      writer.releaseLock();
    } catch {
      // ignore
    }
    try {
      await socket.close();
    } catch {
      // ignore
    }
  }
}
