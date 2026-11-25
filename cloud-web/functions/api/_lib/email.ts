import { connect } from 'cloudflare:sockets';
import type { EmailCodePurpose } from './auth';
import { sendMailOverSmtpSocket } from './smtpClient';

export interface EmailEnv {
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  RESEND_API_KEY?: string;
  BREVO_API_KEY?: string;
  MAIL_FROM?: string;
  MAIL_FROM_NAME?: string;
  ALLOW_DEV_EMAIL_CODE?: string;
}

export interface EmailServiceStatus {
  configured: boolean;
  provider: 'smtp' | 'resend' | 'brevo' | 'none';
  fromEmail: string;
}

export function getEmailServiceStatus(env: EmailEnv): EmailServiceStatus {
  const smtpHost = (env.SMTP_HOST || '').trim();
  const smtpUser = (env.SMTP_USER || '').trim();
  const smtpPass = (env.SMTP_PASS || '').trim();
  const resendKey = (env.RESEND_API_KEY || '').trim();
  const brevoKey = (env.BREVO_API_KEY || '').trim();
  const fromEmail = (env.MAIL_FROM || smtpUser || '').trim();

  if (smtpHost && smtpUser && smtpPass) {
    return {
      configured: Boolean(fromEmail),
      provider: 'smtp',
      fromEmail,
    };
  }
  if (resendKey) {
    return {
      configured: Boolean(fromEmail),
      provider: 'resend',
      fromEmail,
    };
  }
  if (brevoKey) {
    return {
      configured: Boolean(fromEmail),
      provider: 'brevo',
      fromEmail,
    };
  }
  return {
    configured: false,
    provider: 'none',
    fromEmail,
  };
}

function getPurposeMeta(purpose: EmailCodePurpose): { subject: string; heading: string; actionText: string } {
  switch (purpose) {
    case 'register':
      return {
        subject: '【声裁 VoxTrim】注册邮箱验证码',
        heading: '验证您的注册邮箱',
        actionText: '注册声裁账号',
      };
    case 'reset_password':
      return {
        subject: '【声裁 VoxTrim】找回密码验证码',
        heading: '重置您的登录密码',
        actionText: '找回并重置密码',
      };
    case 'bind_email':
      return {
        subject: '【声裁 VoxTrim】绑定邮箱验证码',
        heading: '绑定邮箱到声裁账号',
        actionText: '绑定该邮箱地址',
      };
    case 'verify_email':
      return {
        subject: '【声裁 VoxTrim】邮箱安全验证',
        heading: '完成邮箱安全验证',
        actionText: '验证当前账号邮箱',
      };
  }
}

export async function sendVerificationEmail(
  env: EmailEnv,
  params: {
    to: string;
    code: string;
    purpose: EmailCodePurpose;
    expiresMinutes?: number;
  }
): Promise<{ ok: true; provider: 'smtp' | 'resend' | 'brevo' | 'dev'; devCode?: string }> {
  const smtpHost = (env.SMTP_HOST || '').trim();
  const smtpPort = Number(env.SMTP_PORT || 465) || 465;
  const smtpUser = (env.SMTP_USER || '').trim();
  const smtpPass = (env.SMTP_PASS || '').trim();
  const resendKey = (env.RESEND_API_KEY || '').trim();
  const brevoKey = (env.BREVO_API_KEY || '').trim();
  const fromEmail = (env.MAIL_FROM || smtpUser || '').trim();
  const fromName = (env.MAIL_FROM_NAME || '声裁 VoxTrim').trim() || '声裁 VoxTrim';
  const expiresMinutes = params.expiresMinutes ?? 10;
  const meta = getPurposeMeta(params.purpose);

  const hasSmtp = Boolean(smtpHost && smtpUser && smtpPass);
  if (!hasSmtp && !resendKey && !brevoKey) {
    if ((env.ALLOW_DEV_EMAIL_CODE || '').trim().toLowerCase() === 'true') {
      return { ok: true, provider: 'dev', devCode: params.code };
    }
    throw new Error(
      '邮件服务尚未配置：请在 Cloudflare Pages 环境变量中设置 SMTP_HOST/SMTP_USER/SMTP_PASS 或 RESEND_API_KEY'
    );
  }

  if (!fromEmail) {
    throw new Error('邮件发件人地址未配置：请在环境变量中设置 MAIL_FROM');
  }

  const textBody = `${meta.heading}\n\n您正在申请${meta.actionText}，您的 6 位验证码为：${params.code}\n验证码有效期为 ${expiresMinutes} 分钟，请勿泄露给他人。\n如果这不是您的操作，请忽略此邮件。\n\n—— 声裁 VoxTrim`;

  const htmlBody = `<!doctype html>
<html lang="zh-CN">
<body style="margin:0;padding:24px;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif;color:#f8fafc;">
  <div style="max-width:480px;margin:0 auto;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px 24px;">
    <div style="font-size:12px;letter-spacing:0.08em;color:#94a3b8;font-weight:600;margin-bottom:12px;">声裁 VOXTRIM</div>
    <h1 style="font-size:18px;margin:0 0 12px;color:#f8fafc;">${meta.heading}</h1>
    <p style="font-size:14px;line-height:1.6;color:#cbd5e1;margin:0 0 20px;">
      您正在申请<strong>${meta.actionText}</strong>，请在客户端内输入以下 6 位数字验证码：
    </p>
    <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;padding:16px;text-align:center;margin-bottom:20px;">
      <span style="font-size:30px;font-weight:700;letter-spacing:8px;color:#38bdf8;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${params.code}</span>
    </div>
    <p style="font-size:12px;line-height:1.6;color:#94a3b8;margin:0;">
      验证码将在 <strong>${expiresMinutes} 分钟</strong> 后失效，请勿转发或泄露给他人。若非本人操作，请忽略本邮件。
    </p>
  </div>
</body>
</html>`;

  if (hasSmtp) {
    const socket = connect(
      { hostname: smtpHost, port: smtpPort },
      { secureTransport: 'on', allowHalfOpen: false }
    );
    await sendMailOverSmtpSocket(socket, {
      ehloHost: 'voxtrim.pages.dev',
      username: smtpUser,
      password: smtpPass,
      fromName,
      fromEmail,
      toEmail: params.to,
      subject: meta.subject,
      textBody,
      htmlBody,
    });
    return { ok: true, provider: 'smtp' };
  }

  if (resendKey) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${fromName} <${fromEmail}>`,
        to: [params.to],
        subject: meta.subject,
        html: htmlBody,
        text: textBody,
      }),
    });

    if (!resp.ok) {
      const errData = (await resp.json().catch(() => ({}))) as { message?: string; name?: string };
      throw new Error(errData.message || `Resend 发信失败 (HTTP ${resp.status})`);
    }
    return { ok: true, provider: 'resend' };
  }

  const brevoResp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': brevoKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: fromName, email: fromEmail },
      to: [{ email: params.to }],
      subject: meta.subject,
      htmlContent: htmlBody,
      textContent: textBody,
    }),
  });

  if (!brevoResp.ok) {
    const errData = (await brevoResp.json().catch(() => ({}))) as { message?: string };
    throw new Error(errData.message || `Brevo 发信失败 (HTTP ${brevoResp.status})`);
  }
  return { ok: true, provider: 'brevo' };
}
