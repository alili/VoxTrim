import { describe, expect, it } from 'vitest';
import {
  canAccessAiUsagePage,
  createDefaultClientAdminConfig,
  hashPasscode,
  isWechatUserClientAdmin,
  normalizeClientAdminConfig,
  setupClientAdminPasscode,
  verifyClientAdminPasscode,
} from '../engine/clientAdminAuth';

describe('clientAdminAuth', () => {
  it('creates uninitialized default config and blocks AI usage page for non-admin', () => {
    const def = createDefaultClientAdminConfig();
    expect(def.initialized).toBe(false);
    expect(def.passcodeHash).toBe('');
    expect(canAccessAiUsagePage(false)).toBe(false);
    expect(canAccessAiUsagePage(true)).toBe(true);
  });

  it('rejects passcodes shorter than 6 chars during setup', async () => {
    const def = createDefaultClientAdminConfig();
    await expect(setupClientAdminPasscode(def, '12345')).rejects.toThrow(/至少需要 6 个字符/);
  });

  it('hashes passcode with salt (no plaintext) and verifies correctly', async () => {
    const def = createDefaultClientAdminConfig();
    const configured = await setupClientAdminPasscode(def, 'admin-secret-88', {
      adminName: '主理人管理员',
      bindWechatOpenId: 'wx_openid_12345',
    });
    expect(configured.initialized).toBe(true);
    expect(configured.adminName).toBe('主理人管理员');
    expect(configured.passcodeHash).not.toContain('admin-secret-88');
    expect(configured.salt.length).toBeGreaterThanOrEqual(16);
    expect(configured.allowedWechatOpenIds).toEqual(['wx_openid_12345']);

    expect(await verifyClientAdminPasscode(configured, 'admin-secret-88')).toBe(true);
    expect(await verifyClientAdminPasscode(configured, 'wrong-passcode')).toBe(false);

    const h1 = await hashPasscode('abc12345', 'saltA');
    const h2 = await hashPasscode('abc12345', 'saltB');
    expect(h1).not.toBe(h2);
  });

  it('checks WeChat OpenID whitelist and normalizes invalid raw config', async () => {
    const def = createDefaultClientAdminConfig();
    const configured = await setupClientAdminPasscode(def, 'pass123456', {
      bindWechatOpenId: 'wx_admin_01',
    });
    expect(isWechatUserClientAdmin(configured, 'wx_admin_01')).toBe(true);
    expect(isWechatUserClientAdmin(configured, 'wx_other_99')).toBe(false);
    expect(isWechatUserClientAdmin(def, 'wx_admin_01')).toBe(false);

    const normalized = normalizeClientAdminConfig({ initialized: true, passcodeHash: '', salt: '' });
    expect(normalized.initialized).toBe(false);
  });
});
