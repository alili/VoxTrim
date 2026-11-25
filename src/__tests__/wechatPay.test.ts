import { describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import { isWechatPayConfigured } from '../../cloud-web/functions/api/_lib/wechatPay';

describe('WeChat Native v3 Pay helpers', () => {
  it('generates a valid PNG Data URL for a weixin:// Native code_url', async () => {
    const dataUrl = await QRCode.toDataURL('weixin://wxpay/bizpayurl?pr=test123', {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
    });
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(dataUrl.length).toBeGreaterThan(200);
  });

  it('validates isWechatPayConfigured requires all 5 merchant credentials', () => {
    const fullEnv = {
      WECHAT_PAY_MCH_ID: '1600000001',
      WECHAT_PAY_APP_ID: 'wx1234567890abcdef',
      WECHAT_PAY_SERIAL_NO: 'SERIAL123456',
      WECHAT_PAY_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nMOCK\n-----END PRIVATE KEY-----',
      WECHAT_PAY_APIV3_KEY: '0123456789abcdef0123456789abcdef',
    };
    expect(isWechatPayConfigured(fullEnv)).toBe(true);
    expect(isWechatPayConfigured({ ...fullEnv, WECHAT_PAY_MCH_ID: '' })).toBe(false);
    expect(isWechatPayConfigured({ ...fullEnv, WECHAT_PAY_APP_ID: '   ' })).toBe(false);
    expect(isWechatPayConfigured({ ...fullEnv, WECHAT_PAY_SERIAL_NO: undefined })).toBe(false);
    expect(isWechatPayConfigured({ ...fullEnv, WECHAT_PAY_PRIVATE_KEY: '' })).toBe(false);
    expect(isWechatPayConfigured({ ...fullEnv, WECHAT_PAY_APIV3_KEY: '' })).toBe(false);
  });
});
