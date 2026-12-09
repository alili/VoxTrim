import { describe, expect, it, vi } from 'vitest';
import {
  clearAccountSession,
  saveAccountSession,
} from '../engine/accountAuth';
import {
  AI_PROVIDERS_CATALOG,
  GEMINI_RECOMMENDED_MODELS,
  applyPlatformConfigToProjectState,
  buildAsrConfigFromPlatform,
  buildLlmConfigForFeature,
  clearAllAiPlatformSecrets,
  countConfiguredProviders,
  createCustomGateway,
  createDefaultAiPlatformConfig,
  hasProviderCredentials,
  isFeatureUsingProvider,
  maskSecretKey,
  normalizeAiPlatformConfig,
  removeCustomGateway,
  toggleFeatureForProvider,
} from '../engine/aiPlatformConfig';
import {
  createEmptyProjectState,
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
} from '../data/emptyProject';

describe('AI Platform Configuration Engine', () => {
  it('treats all backends as backend-managed without requiring client API keys', () => {
    expect(maskSecretKey('')).toBe('未配置');
    expect(maskSecretKey('short')).toBe('••••••••');
    expect(maskSecretKey('sk-1234567890abcdef')).toBe('sk-1••••••cdef');

    const cfg = createDefaultAiPlatformConfig();
    expect(countConfiguredProviders(cfg)).toBe(3);
    for (const provider of AI_PROVIDERS_CATALOG) {
      expect(provider.requiresKey).toBe(false);
      expect(hasProviderCredentials(cfg, provider.id)).toBe(true);
    }
  });

  it('supports switching features per AI backend and reflects active state accurately', () => {
    let cfg = createDefaultAiPlatformConfig();
    expect(isFeatureUsingProvider(cfg, 'asr_transcribe', 'local_sensevoice')).toBe(true);

    // Switch ASR to DeepSeek
    cfg = toggleFeatureForProvider(cfg, 'asr_transcribe', 'deepseek');
    expect(cfg.routing.asrProvider).toBe('deepseek');
    expect(isFeatureUsingProvider(cfg, 'asr_transcribe', 'deepseek')).toBe(true);
    expect(isFeatureUsingProvider(cfg, 'asr_transcribe', 'local_sensevoice')).toBe(false);

    // Toggle off DeepSeek ASR reverts to local_sensevoice
    cfg = toggleFeatureForProvider(cfg, 'asr_transcribe', 'deepseek');
    expect(cfg.routing.asrProvider).toBe('local_sensevoice');

    // Enable Volcengine speaker separation (auto switches ASR to volcengine_doubao)
    cfg = toggleFeatureForProvider(cfg, 'speaker_separation', 'volcengine_doubao');
    expect(cfg.routing.asrProvider).toBe('volcengine_doubao');
    expect(cfg.routing.enableSingleFileSpeakerSep).toBe(true);
    expect(isFeatureUsingProvider(cfg, 'speaker_separation', 'volcengine_doubao')).toBe(true);

    // Switch analysis to Gemini and shownotes to OpenAI independently
    cfg = toggleFeatureForProvider(cfg, 'transcript_analysis', 'gemini');
    cfg = toggleFeatureForProvider(cfg, 'shownotes_generate', 'openai');
    expect(isFeatureUsingProvider(cfg, 'transcript_analysis', 'gemini')).toBe(true);
    expect(isFeatureUsingProvider(cfg, 'shownotes_generate', 'openai')).toBe(true);

    // Toggle Gemini analysis off -> falls back to local_only
    cfg = toggleFeatureForProvider(cfg, 'transcript_analysis', 'gemini');
    expect(cfg.routing.analysisProvider).toBe('local_only');
    expect(isFeatureUsingProvider(cfg, 'transcript_analysis', 'local_sensevoice')).toBe(true);
  });

  it('builds backend-proxied ASR and LLM configs without client keys', () => {
    const cfg = createDefaultAiPlatformConfig();
    cfg.providers.deepseek.apiKey = 'legacy-key-ignored';
    cfg.providers.gemini.apiKey = 'legacy-key-ignored';
    cfg.routing.asrProvider = 'volcengine_doubao';
    cfg.routing.analysisProvider = 'gemini';
    cfg.routing.shownotesProvider = 'local_only';

    const asrCfg = buildAsrConfigFromPlatform(cfg);
    expect(asrCfg.provider).toBe('volcengine_doubao');
    expect(asrCfg.apiKey).toBe('');
    expect(asrCfg.volcApiKey).toBe('');
    expect(asrCfg.cloudProxyUrl).toBeTruthy();

    const analysisLlm = buildLlmConfigForFeature(cfg, 'transcript_analysis');
    expect(analysisLlm.provider).toBe('gemini');
    expect(analysisLlm.apiKey).toBe('');
    expect(analysisLlm.preferCloudProxy).toBe(true);
    expect(analysisLlm.cloudProxyUrl).toBeTruthy();
    expect(analysisLlm.forceLocalOnly).toBeUndefined();

    const shownotesLlm = buildLlmConfigForFeature(cfg, 'shownotes_generate');
    expect(shownotesLlm.apiKey).toBe('');
    expect(shownotesLlm.forceLocalOnly).toBe(true);
  });

  it('hydrates project state with backend proxy routing and empty client keys', () => {
    const cfg = createDefaultAiPlatformConfig();
    cfg.routing.analysisProvider = 'deepseek';

    const baseProject = createEmptyProjectState();
    const hydrated = applyPlatformConfigToProjectState(baseProject, cfg);
    expect(hydrated.llmConfig.apiKey).toBe('');
    expect(hydrated.llmConfig.preferCloudProxy).toBe(true);
    expect(hydrated.llmConfig.cloudProxyUrl).toBeTruthy();
    expect(hydrated.asrConfig?.apiKey).toBe('');

    const projectJson = serializeProjectToPodcraftJson(hydrated);
    const reloaded = parsePodcraftProjectJson(projectJson);
    expect(reloaded.llmConfig.apiKey).toBe('');
  });

  it('normalizes partial/corrupt JSON and clears secrets cleanly', () => {
    const normalized = normalizeAiPlatformConfig({
      providers: {
        gemini: { apiKey: 'AIza-test' },
      },
      routing: {
        asrProvider: 'invalid_value',
        shownotesProvider: 'gemini',
      },
    });
    expect(normalized.routing.asrProvider).toBe('local_sensevoice');
    expect(normalized.routing.shownotesProvider).toBe('gemini');

    const cleared = clearAllAiPlatformSecrets(normalized);
    expect(cleared.providers.gemini.apiKey).toBe('');
    expect(AI_PROVIDERS_CATALOG.length).toBe(6);
  });

  it('provides recommended mainstream Gemini models and preserves selected model id', () => {
    const ids = GEMINI_RECOMMENDED_MODELS.map((m) => m.id);
    expect(ids).toContain('gemini-4-hydrogen');
    expect(ids).toContain('gemini-3.8-flash');
    expect(ids).toContain('gemini-2.5-flash');

    const normalized = normalizeAiPlatformConfig({
      providers: {
        gemini: { model: 'gemini-4-hydrogen' },
      },
    });
    expect(normalized.providers.gemini.model).toBe('gemini-4-hydrogen');
  });

  it('allows Studio BYOK keys only when allowByok and byokEnabled are both true', () => {
    const cfg = createDefaultAiPlatformConfig();
    cfg.byokEnabled = true;
    cfg.providers.deepseek.apiKey = 'sk-studio-secret';
    cfg.routing.analysisProvider = 'deepseek';

    const nonStudio = buildLlmConfigForFeature(cfg, 'transcript_analysis', undefined, {
      allowByok: false,
    });
    expect(nonStudio.apiKey).toBe('');
    expect(nonStudio.preferCloudProxy).toBe(true);
    expect(nonStudio.allowByok).toBe(false);

    const studio = buildLlmConfigForFeature(cfg, 'transcript_analysis', undefined, {
      allowByok: true,
    });
    expect(studio.apiKey).toBe('sk-studio-secret');
    expect(studio.preferCloudProxy).toBe(false);
    expect(studio.allowByok).toBe(true);
  });

  it('supports Studio custom gateways with type selection, custom keys, routing, and cleanup', () => {
    const openRouterGw = createCustomGateway({
      type: 'openai_compatible',
      name: 'OpenRouter 网关',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-custom-123',
      model: 'anthropic/claude-3.5-sonnet',
    });
    const claudeGw = createCustomGateway({
      type: 'anthropic',
      name: 'Claude 直连',
      apiKey: 'sk-ant-custom-456',
    });
    const volcGw = createCustomGateway({
      type: 'volcengine_doubao',
      name: '自有火山分轨',
      volcAppId: 'app-999',
      volcAccessToken: 'tok-999',
      volcSsdVersion: '300',
    });

    let cfg = createDefaultAiPlatformConfig();
    cfg.customGateways = [openRouterGw, claudeGw, volcGw];
    cfg = toggleFeatureForProvider(cfg, 'transcript_analysis', openRouterGw.id);
    cfg = toggleFeatureForProvider(cfg, 'shownotes_generate', claudeGw.id);
    cfg = toggleFeatureForProvider(cfg, 'speaker_separation', volcGw.id);

    expect(isFeatureUsingProvider(cfg, 'transcript_analysis', openRouterGw.id)).toBe(true);
    expect(isFeatureUsingProvider(cfg, 'shownotes_generate', claudeGw.id)).toBe(true);
    expect(isFeatureUsingProvider(cfg, 'speaker_separation', volcGw.id)).toBe(true);

    const normalized = normalizeAiPlatformConfig(cfg);
    expect(normalized.customGateways?.length).toBe(3);
    expect(normalized.routing.analysisProvider).toBe(openRouterGw.id);
    expect(normalized.routing.shownotesProvider).toBe(claudeGw.id);
    expect(normalized.routing.asrProvider).toBe(volcGw.id);

    // Studio resolves custom gateway directly without cloud proxy
    const analysisLlm = buildLlmConfigForFeature(normalized, 'transcript_analysis', undefined, {
      allowByok: true,
    });
    expect(analysisLlm.provider).toBe('openai');
    expect(analysisLlm.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(analysisLlm.apiKey).toBe('sk-or-custom-123');
    expect(analysisLlm.model).toBe('anthropic/claude-3.5-sonnet');
    expect(analysisLlm.allowByok).toBe(true);
    expect(analysisLlm.preferCloudProxy).toBe(false);

    const claudeLlm = buildLlmConfigForFeature(normalized, 'shownotes_generate', undefined, {
      allowByok: true,
    });
    expect(claudeLlm.provider).toBe('anthropic');
    expect(claudeLlm.baseUrl).toBe('https://api.anthropic.com/v1');
    expect(claudeLlm.apiKey).toBe('sk-ant-custom-456');

    const volcAsr = buildAsrConfigFromPlatform(normalized, undefined, { allowByok: true });
    expect(volcAsr.provider).toBe('volcengine_doubao');
    expect(volcAsr.volcAppId).toBe('app-999');
    expect(volcAsr.volcAccessToken).toBe('tok-999');
    expect(volcAsr.volcSsdVersion).toBe('300');
    expect(volcAsr.allowByok).toBe(true);

    // Non-Studio falls back safely without leaking custom keys
    const nonStudioLlm = buildLlmConfigForFeature(normalized, 'transcript_analysis', undefined, {
      allowByok: false,
    });
    expect(nonStudioLlm.apiKey).toBe('');
    expect(nonStudioLlm.preferCloudProxy).toBe(true);
    expect(nonStudioLlm.allowByok).toBe(false);

    const nonStudioAsr = buildAsrConfigFromPlatform(normalized, undefined, { allowByok: false });
    expect(nonStudioAsr.provider).toBe('local_sensevoice');
    expect(nonStudioAsr.allowByok).toBe(false);

    // Removing gateway resets routing and clears secrets cleanly
    const removed = removeCustomGateway(normalized, openRouterGw.id);
    expect(removed.routing.analysisProvider).toBe('local_only');
    expect(removed.customGateways?.length).toBe(2);

    const cleared = clearAllAiPlatformSecrets(removed);
    expect(cleared.customGateways?.every((g) => !g.apiKey && !g.volcAccessToken)).toBe(true);
  });

  it('detects whether OpenAI is enabled in config and respects allowByok', async () => {
    const { isOpenAiEnabledInConfig } = await import('../engine/aiPlatformConfig');
    const base = createDefaultAiPlatformConfig();
    expect(isOpenAiEnabledInConfig(base, false)).toBe(false);
    expect(isOpenAiEnabledInConfig(base, true)).toBe(false);

    const withKey = {
      ...base,
      providers: {
        ...base.providers,
        openai: { ...base.providers.openai, apiKey: 'sk-test-123' },
      },
    };
    expect(isOpenAiEnabledInConfig(withKey, false)).toBe(false);
    expect(isOpenAiEnabledInConfig(withKey, true)).toBe(true);

    const withRouting = {
      ...base,
      routing: { ...base.routing, analysisProvider: 'openai' as const },
    };
    expect(isOpenAiEnabledInConfig(withRouting, true)).toBe(true);

    const withGateway = {
      ...base,
      customGateways: [
        createCustomGateway({
          type: 'openai_compatible',
          name: 'OpenAI 网关',
          apiKey: 'sk-gw',
        }),
      ],
    };
    expect(isOpenAiEnabledInConfig(withGateway, true)).toBe(true);
  });

  it('strips authToken when serializing or parsing .podcraft project files', () => {
    const baseProject = createEmptyProjectState();
    baseProject.llmConfig = {
      ...baseProject.llmConfig,
      authToken: 'stale_jwt_token',
    };
    if (baseProject.asrConfig) {
      baseProject.asrConfig = {
        ...baseProject.asrConfig,
        authToken: 'stale_asr_token',
      };
    }

    const projectJson = serializeProjectToPodcraftJson(baseProject);
    expect(projectJson).not.toContain('stale_jwt_token');
    expect(projectJson).not.toContain('stale_asr_token');

    // Simulate legacy .podcraft JSON that still has embedded authToken
    const legacyObj = JSON.parse(projectJson) as {
      project: { llmConfig: Record<string, unknown>; asrConfig: Record<string, unknown> };
    };
    legacyObj.project.llmConfig.authToken = 'legacy_stale_token';
    legacyObj.project.asrConfig.authToken = 'legacy_stale_asr';

    const reloaded = parsePodcraftProjectJson(JSON.stringify(legacyObj));
    expect(reloaded.llmConfig.authToken).toBeUndefined();
    expect(reloaded.asrConfig?.authToken).toBeUndefined();
  });

  it('prefers live account session token over stale fallback/existing authToken', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
    saveAccountSession({
      token: 'fresh_live_token',
      provider: 'email',
      loggedInAt: Date.now(),
      user: {
        id: 'u_1',
        nickname: '测试主播',
        avatarUrl: '',
        authProvider: 'email',
      },
    });

    const cfg = createDefaultAiPlatformConfig();
    cfg.routing.shownotesProvider = 'deepseek';
    cfg.routing.asrProvider = 'volcengine_doubao';

    const llmCfg = buildLlmConfigForFeature(cfg, 'shownotes_generate', {
      provider: 'deepseek',
      apiKey: '',
      baseUrl: '',
      model: 'deepseek-chat',
      authToken: 'stale_project_token',
    });
    expect(llmCfg.authToken).toBe('fresh_live_token');

    const asrCfg = buildAsrConfigFromPlatform(cfg, {
      provider: 'volcengine_doubao',
      apiKey: '',
      baseUrl: '',
      model: '',
      fallbackToLocal: true,
      volcSsdVersion: '200',
      enableSingleFileSpeakerSep: true,
      authToken: 'stale_asr_token',
    });
    expect(asrCfg.authToken).toBe('fresh_live_token');

    clearAccountSession();
    vi.unstubAllGlobals();
  });
});
