import { describe, expect, it } from 'vitest';
import {
  AI_PROVIDERS_CATALOG,
  GEMINI_RECOMMENDED_MODELS,
  applyPlatformConfigToProjectState,
  buildAsrConfigFromPlatform,
  buildLlmConfigForFeature,
  clearAllAiPlatformSecrets,
  countConfiguredProviders,
  createDefaultAiPlatformConfig,
  hasProviderCredentials,
  isFeatureUsingProvider,
  maskSecretKey,
  normalizeAiPlatformConfig,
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
});
