import { describe, expect, it } from 'vitest';
import {
  base64EncodeUtf8,
  buildMimeEmailMessage,
  sendMailOverSmtpSocket,
  SmtpSocketLike,
} from '../../cloud-web/functions/api/_lib/smtpClient';

function createMockSmtpSocket(responder: (cmd: string) => string[]): {
  socket: SmtpSocketLike;
  sentChunks: string[];
  isClosed: () => boolean;
} {
  const sentChunks: string[] = [];
  let closed = false;
  let serverController!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      serverController = controller;
      controller.enqueue(encoder.encode('220 smtp.feishu.cn ESMTP\r\n'));
    },
  });

  let pendingLine = '';
  let inData = false;
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const text = decoder.decode(chunk);
      sentChunks.push(text);
      pendingLine += text;

      if (inData) {
        if (pendingLine.includes('\r\n.\r\n')) {
          inData = false;
          pendingLine = '';
          serverController.enqueue(encoder.encode('250 2.0.0 OK queued\r\n'));
        }
        return;
      }

      while (pendingLine.includes('\r\n')) {
        const idx = pendingLine.indexOf('\r\n');
        const cmd = pendingLine.slice(0, idx);
        pendingLine = pendingLine.slice(idx + 2);
        if (cmd === 'DATA') {
          inData = true;
        }
        const replies = responder(cmd);
        for (const r of replies) {
          serverController.enqueue(encoder.encode(`${r}\r\n`));
        }
        if (cmd === 'DATA') {
          break;
        }
      }
    },
  });

  return {
    socket: {
      readable,
      writable,
      opened: Promise.resolve(),
      close: () => {
        closed = true;
      },
    },
    sentChunks,
    isClosed: () => closed,
  };
}

describe('smtpClient (Cloudflare Sockets SMTPS)', () => {
  it('encodes UTF-8 strings and builds multipart MIME email with base64 body', () => {
    const b64 = base64EncodeUtf8('声裁 VoxTrim');
    expect(b64).toBeTruthy();

    const mime = buildMimeEmailMessage({
      fromName: '声裁 VoxTrim',
      fromEmail: 'pod@daohan.wang',
      toEmail: 'listener@example.com',
      subject: '【声裁】注册验证码',
      textBody: '您的验证码是 123456',
      htmlBody: '<p>您的验证码是 <b>123456</b></p>',
    });

    expect(mime).toContain('From: =?UTF-8?B?');
    expect(mime).toContain('<pod@daohan.wang>');
    expect(mime).toContain('To: <listener@example.com>');
    expect(mime).toContain('Content-Type: multipart/alternative;');
    expect(mime).toContain('Content-Transfer-Encoding: base64');
    expect(mime).toContain(base64EncodeUtf8('您的验证码是 123456'));
  });

  it('completes EHLO, AUTH LOGIN, MAIL FROM, RCPT TO, DATA and QUIT over mock socket', async () => {
    const receivedCommands: string[] = [];
    const { socket, isClosed } = createMockSmtpSocket((cmd) => {
      receivedCommands.push(cmd);
      if (cmd.startsWith('EHLO ')) {
        return ['250-n208-097-102', '250 AUTH PLAIN LOGIN'];
      }
      if (cmd === 'AUTH LOGIN') {
        return ['334 VXNlcm5hbWU6'];
      }
      if (cmd === base64EncodeUtf8('pod@daohan.wang')) {
        return ['334 UGFzc3dvcmQ6'];
      }
      if (cmd === base64EncodeUtf8('secret-pass')) {
        return ['235 2.7.0 Authentication successful'];
      }
      if (cmd.startsWith('MAIL FROM:') || cmd.startsWith('RCPT TO:')) {
        return ['250 2.1.0 OK'];
      }
      if (cmd === 'DATA') {
        return ['354 End data with <CR><LF>.<CR><LF>'];
      }
      if (cmd === 'QUIT') {
        return ['221 2.0.0 Bye'];
      }
      return ['500 Unknown command'];
    });

    await sendMailOverSmtpSocket(socket, {
      ehloHost: 'voxtrim.pages.dev',
      username: 'pod@daohan.wang',
      password: 'secret-pass',
      fromName: '声裁 VoxTrim',
      fromEmail: 'pod@daohan.wang',
      toEmail: 'user@example.com',
      subject: '验证码',
      textBody: '123456',
      htmlBody: '<p>123456</p>',
    });

    expect(receivedCommands).toEqual([
      'EHLO voxtrim.pages.dev',
      'AUTH LOGIN',
      base64EncodeUtf8('pod@daohan.wang'),
      base64EncodeUtf8('secret-pass'),
      'MAIL FROM:<pod@daohan.wang>',
      'RCPT TO:<user@example.com>',
      'DATA',
      'QUIT',
    ]);
    expect(isClosed()).toBe(true);
  });

  it('throws clear error when SMTP AUTH fails with 535', async () => {
    const { socket, isClosed } = createMockSmtpSocket((cmd) => {
      if (cmd.startsWith('EHLO ')) return ['250 AUTH LOGIN'];
      if (cmd === 'AUTH LOGIN') return ['334 VXNlcm5hbWU6'];
      if (cmd === base64EncodeUtf8('pod@daohan.wang')) return ['334 UGFzc3dvcmQ6'];
      return ['535 5.7.8 Authentication failed'];
    });

    await expect(
      sendMailOverSmtpSocket(socket, {
        ehloHost: 'voxtrim.pages.dev',
        username: 'pod@daohan.wang',
        password: 'wrong',
        fromName: '声裁',
        fromEmail: 'pod@daohan.wang',
        toEmail: 'user@example.com',
        subject: '验证码',
        textBody: '123456',
        htmlBody: '<p>123456</p>',
      })
    ).rejects.toThrow('SMTP 命令失败 (535)');
    expect(isClosed()).toBe(true);
  });
});
