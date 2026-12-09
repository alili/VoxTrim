import { invoke } from '@tauri-apps/api/core';
import { AsrConfig, LlmConfig, PodcastProjectState } from '../types/podcast';
import { getCloudBaseUrl } from './cloudSyncClient';
import { loadAccountSession } from './accountAuth';

export type AiProviderId =
  | 'local_sensevoice'
  | 'deepseek'
  | 'gemini'
  | 'openai'
  | 'volcengine_doubao'
  | 'xfyun';

export type CustomGatewayId = `custom:${string}`;
export type CustomGatewayType =
  | 'openai_compatible'
  | 'deepseek'
  | 'gemini'
  | 'anthropic'
  | 'volcengine_doubao';

export type AiProviderSelectionId = AiProviderId | CustomGatewayId;

export type AiFeatureId =
  | 'asr_transcribe'
  | 'speaker_separation'
  | 'live_correction'
  | 'transcript_optimize'
  | 'transcript_analysis'
  | 'shownotes_generate';

export type AsrFeatureProvider =
  | 'local_sensevoice'
  | 'deepseek'
  | 'volcengine_doubao'
  | 'xfyun'
  | CustomGatewayId;

export type LlmFeatureProvider = 'local_only' | 'deepseek' | 'gemini' | 'openai' | CustomGatewayId;

export interface CustomAiGateway {
  id: CustomGatewayId;
  name: string;
  type: CustomGatewayType;
  apiKey: string;
  baseUrl: string;
  model: string;
  volcAppId?: string;
  volcAccessToken?: string;
  volcSsdVersion?: '200' | '300';
  createdAt?: string;
}

export interface CustomGatewayTypeDescriptor {
  type: CustomGatewayType;
  label: string;
  shortLabel: string;
  description: string;
  defaultName: string;
  defaultBaseUrl: string;
  defaultModel: string;
  keyPlaceholder: string;
  baseUrlPlaceholder: string;
  modelPlaceholder: string;
  supportedFeatures: AiFeatureId[];
}

export interface AiPlatformConfig {
  version: 1;
  byokEnabled?: boolean;
  customGateways?: CustomAiGateway[];
  providers: {
    deepseek: {
      apiKey: string;
      asrBaseUrl: string;
      llmBaseUrl: string;
      model: string;
    };
    gemini: {
      apiKey: string;
      model: string;
    };
    openai: {
      apiKey: string;
      baseUrl: string;
      model: string;
    };
    volcengine_doubao: {
      volcApiKey: string;
      volcAccessKeyId: string;
      volcSecretAccessKey: string;
      volcAppId: string;
      volcAccessToken: string;
      volcSsdVersion: '200' | '300';
      volcUsername: string;
      volcAccountId: string;
    };
    xfyun: {
      accent: string;
      enableVoiceprint: boolean;
    };
  };
  routing: {
    asrProvider: AsrFeatureProvider;
    asrFallbackToLocal: boolean;
    enableSingleFileSpeakerSep: boolean;
    analysisProvider: LlmFeatureProvider;
    shownotesProvider: LlmFeatureProvider;
    liveCorrectionProvider: LlmFeatureProvider;
    transcriptOptimizeProvider: LlmFeatureProvider;
  };
}

export interface AiFeatureDescriptor {
  id: AiFeatureId;
  name: string;
  shortLabel: string;
  description: string;
}

export interface AiProviderDescriptor {
  id: AiProviderId;
  name: string;
  vendor: string;
  badge: string;
  description: string;
  requiresKey: boolean;
  supportedFeatures: AiFeatureId[];
}

export const AI_FEATURES_CATALOG: AiFeatureDescriptor[] = [
  {
    id: 'asr_transcribe',
    name: '语音转写与词级时间轴',
    shortLabel: '语音转写 ASR',
    description: '将多轨或单轨播客音频转为带时间戳与标点的逐字文稿',
  },
  {
    id: 'speaker_separation',
    name: '单文件多说话人分离',
    shortLabel: '说话人分离',
    description: '从单条混音音频中自动区分主持人与嘉宾声纹并拆轨',
  },
  {
    id: 'live_correction',
    name: '录制模式流式纠错',
    shortLabel: '流式辅助纠正',
    description: '录制时先用本地模型快速出字，再由云端大模型流式纠正同音错字与专有名词',
  },
  {
    id: 'transcript_optimize',
    name: '文稿文字与时间戳精校',
    shortLabel: '文字与时间精校',
    description: '结合在线大模型纠错断句与声学包络对齐，优化逐字稿文字与毫秒级时间戳准确性',
  },
  {
    id: 'transcript_analysis',
    name: 'AI 节目摘要与控场诊断',
    shortLabel: '节目摘要分析',
    description: '生成高点击率标题候选、节目概要与主客控场节奏点评',
  },
  {
    id: 'shownotes_generate',
    name: 'Shownotes 智能生成',
    shortLabel: 'Shownotes 生成',
    description: '提炼结构化节目简介、时间轴章节、活动海报与听友福利',
  },
];

export const AI_PROVIDERS_CATALOG: AiProviderDescriptor[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    vendor: '深度求索',
    badge: '后端托管 · ASR + LLM',
    description: '由后端接口统一托管密钥，支持云端语音转写与高性价比中文大模型分析',
    requiresKey: false,
    supportedFeatures: [
      'asr_transcribe',
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    vendor: 'Google AI',
    badge: '后端托管 · 长文本 LLM',
    description: '由后端接口统一托管密钥，超大上下文窗口，适合整期长播客文稿摘要与 Shownotes 提炼',
    requiresKey: false,
    supportedFeatures: [
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI / 兼容网关',
    vendor: 'OpenAI Compatible',
    badge: '后端托管 · 通用接口',
    description: '由后端接口统一托管密钥与网关配置，支持 GPT 系列与兼容接口',
    requiresKey: false,
    supportedFeatures: [
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
  {
    id: 'volcengine_doubao',
    name: '火山引擎豆包语音',
    vendor: '字节跳动 · 火山引擎',
    badge: '高精 ASR + 分轨',
    description: '提供高精度中文语音识别与单文件多说话人自动分离 (200/300)',
    requiresKey: false,
    supportedFeatures: ['asr_transcribe', 'speaker_separation'],
  },
  {
    id: 'xfyun',
    name: '科大讯飞语音',
    vendor: '科大讯飞 · iFLYTEK',
    badge: '后端托管 · 听写 + 声纹',
    description: '由后端接口统一托管鉴权，支持流式语音听写 (IAT v2) 与单文件声纹说话人分离 (s782b4996)',
    requiresKey: false,
    supportedFeatures: ['asr_transcribe', 'speaker_separation'],
  },
  {
    id: 'local_sensevoice',
    name: '本地离线引擎',
    vendor: 'SenseVoice + Silero VAD',
    badge: '离线免费',
    description: '完全在本机运行的神经网络语音识别与声学分轨，无需网络与后端请求',
    requiresKey: false,
    supportedFeatures: [
      'asr_transcribe',
      'speaker_separation',
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
];

const BROWSER_STORAGE_KEY = 'tapwave_local_ai_config_v1';

export const CUSTOM_GATEWAY_TYPE_CATALOG: CustomGatewayTypeDescriptor[] = [
  {
    type: 'openai_compatible',
    label: 'OpenAI 兼容网关',
    shortLabel: 'OpenAI 兼容',
    description: '适用于 OpenAI、OpenRouter、硅基流动、通义千问、智谱、Kimi、OneAPI、Ollama 等兼容接口',
    defaultName: 'OpenAI 兼容网关',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    keyPlaceholder: 'sk-...',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    modelPlaceholder: 'gpt-4o-mini / qwen-plus / deepseek-v3',
    supportedFeatures: [
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
  {
    type: 'deepseek',
    label: 'DeepSeek 自定义网关',
    shortLabel: 'DeepSeek',
    description: '支持 DeepSeek 官方或中转地址，同时提供语音转写与大模型文本分析能力',
    defaultName: 'DeepSeek 自定义网关',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    keyPlaceholder: 'sk-...',
    baseUrlPlaceholder: 'https://api.deepseek.com/v1',
    modelPlaceholder: 'deepseek-chat / deepseek-reasoner',
    supportedFeatures: [
      'asr_transcribe',
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
  {
    type: 'gemini',
    label: 'Google Gemini 网关',
    shortLabel: 'Gemini',
    description: '支持 Google AI Studio 官方 Key 或自定义 Gemini 反代网关，超大上下文长文分析',
    defaultName: 'Gemini 自定义网关',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    keyPlaceholder: 'AIza...',
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com/v1beta',
    modelPlaceholder: 'gemini-2.5-flash / gemini-4-carbon',
    supportedFeatures: [
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
  {
    type: 'anthropic',
    label: 'Anthropic Claude 网关',
    shortLabel: 'Claude',
    description: '支持 Anthropic 官方 /messages 接口或兼容中转网关，适合高质量长文提炼与公众号写作',
    defaultName: 'Claude 自定义网关',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-7-sonnet-latest',
    keyPlaceholder: 'sk-ant-...',
    baseUrlPlaceholder: 'https://api.anthropic.com/v1',
    modelPlaceholder: 'claude-3-7-sonnet-latest',
    supportedFeatures: [
      'live_correction',
      'transcript_optimize',
      'transcript_analysis',
      'shownotes_generate',
    ],
  },
  {
    type: 'volcengine_doubao',
    label: '火山引擎豆包语音',
    shortLabel: '火山豆包',
    description: '填入自有火山引擎 App ID 与 Access Token，直连高精度中文 ASR 与说话人分离',
    defaultName: '火山豆包自定义网关',
    defaultBaseUrl: '',
    defaultModel: '',
    keyPlaceholder: 'Access Token',
    baseUrlPlaceholder: '',
    modelPlaceholder: '',
    supportedFeatures: ['asr_transcribe', 'speaker_separation'],
  },
];

export function isCustomGatewayId(id: string): id is CustomGatewayId {
  return typeof id === 'string' && id.startsWith('custom:');
}

export function getCustomGatewayTypeMeta(type: CustomGatewayType): CustomGatewayTypeDescriptor {
  return (
    CUSTOM_GATEWAY_TYPE_CATALOG.find((item) => item.type === type) ??
    CUSTOM_GATEWAY_TYPE_CATALOG[0]
  );
}

export function getCustomGatewayById(
  config: AiPlatformConfig,
  id: string
): CustomAiGateway | null {
  if (!isCustomGatewayId(id)) return null;
  return (config.customGateways ?? []).find((gw) => gw.id === id) ?? null;
}

export function hasCustomGatewayCredentials(gw: CustomAiGateway): boolean {
  if (gw.type === 'volcengine_doubao') {
    return Boolean(gw.volcAppId?.trim() && gw.volcAccessToken?.trim());
  }
  return Boolean(gw.apiKey.trim());
}

export function createCustomGateway(input: {
  type: CustomGatewayType;
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  volcAppId?: string;
  volcAccessToken?: string;
  volcSsdVersion?: '200' | '300';
}): CustomAiGateway {
  const meta = getCustomGatewayTypeMeta(input.type);
  const rand = Math.random().toString(36).slice(2, 7);
  return {
    id: `custom:gw_${Date.now()}_${rand}`,
    name: input.name?.trim() || meta.defaultName,
    type: input.type,
    apiKey: input.apiKey?.trim() ?? '',
    baseUrl: input.baseUrl?.trim() ?? meta.defaultBaseUrl,
    model: input.model?.trim() ?? meta.defaultModel,
    volcAppId: input.volcAppId?.trim() ?? '',
    volcAccessToken: input.volcAccessToken?.trim() ?? '',
    volcSsdVersion: input.volcSsdVersion === '300' ? '300' : '200',
    createdAt: new Date().toISOString(),
  };
}

export function removeCustomGateway(
  config: AiPlatformConfig,
  gatewayId: CustomGatewayId
): AiPlatformConfig {
  const nextGateways = (config.customGateways ?? []).filter((gw) => gw.id !== gatewayId);
  const nextRouting = { ...config.routing };
  if (nextRouting.asrProvider === gatewayId) {
    nextRouting.asrProvider = 'local_sensevoice';
  }
  if (nextRouting.analysisProvider === gatewayId) {
    nextRouting.analysisProvider = 'local_only';
  }
  if (nextRouting.shownotesProvider === gatewayId) {
    nextRouting.shownotesProvider = 'local_only';
  }
  if (nextRouting.liveCorrectionProvider === gatewayId) {
    nextRouting.liveCorrectionProvider = 'local_only';
  }
  if (nextRouting.transcriptOptimizeProvider === gatewayId) {
    nextRouting.transcriptOptimizeProvider = 'local_only';
  }
  return {
    ...config,
    customGateways: nextGateways,
    routing: nextRouting,
  };
}

export interface GeminiModelPreset {
  id: string;
  label: string;
  tag?: string;
  description: string;
}

export const GEMINI_RECOMMENDED_MODELS: GeminiModelPreset[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    tag: '推荐',
    description: '新一代高速主力模型，兼顾理解力与响应速度，适合日常文稿分析与纠错',
  },
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    tag: '高效推理',
    description: '高性价比推理模型，推理更快、Token 消耗更低',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    tag: '均衡',
    description: '均衡深度推理与长文本归纳能力，适合复杂节目分析与 Shownotes',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    tag: '旗舰',
    description: '旗舰级复杂推理模型，1M 上下文窗口，适合超长播客深度提炼',
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    tag: 'Flash',
    description: 'Gemini 3 系列最新高性价比 Flash 模型，高吞吐低延迟',
  },
  {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro',
    tag: 'Preview',
    description: 'Gemini 3 系列高能力 Pro 预览版',
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    tag: '旧版兼容',
    description: '旧版快速模型（官方正逐步迁移至新版 Flash / Gemini 4 系列）',
  },
  {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    tag: '旧版兼容',
    description: '旧版稳定推理模型，保留向后兼容',
  },
];

export function createDefaultAiPlatformConfig(): AiPlatformConfig {
  return {
    version: 1,
    byokEnabled: false,
    customGateways: [],
    providers: {
      deepseek: {
        apiKey: '',
        asrBaseUrl: 'https://api.deepseek.com',
        llmBaseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
      },
      gemini: {
        apiKey: '',
        model: 'gemini-2.5-flash',
      },
      openai: {
        apiKey: '',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
      },
      volcengine_doubao: {
        volcApiKey: '',
        volcAccessKeyId: '',
        volcSecretAccessKey: '',
        volcAppId: '',
        volcAccessToken: '',
        volcSsdVersion: '200',
        volcUsername: '',
        volcAccountId: '',
      },
      xfyun: {
        accent: 'mandarin',
        enableVoiceprint: true,
      },
    },
    routing: {
      asrProvider: 'local_sensevoice',
      asrFallbackToLocal: true,
      enableSingleFileSpeakerSep: true,
      analysisProvider: 'deepseek',
      shownotesProvider: 'deepseek',
      liveCorrectionProvider: 'deepseek',
      transcriptOptimizeProvider: 'deepseek',
    },
  };
}

export function normalizeAiPlatformConfig(raw: unknown): AiPlatformConfig {
  const def = createDefaultAiPlatformConfig();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Record<string, unknown>;
  const providers = (obj.providers && typeof obj.providers === 'object'
    ? obj.providers
    : {}) as Record<string, unknown>;
  const ds = (providers.deepseek && typeof providers.deepseek === 'object'
    ? providers.deepseek
    : {}) as Record<string, unknown>;
  const gm = (providers.gemini && typeof providers.gemini === 'object'
    ? providers.gemini
    : {}) as Record<string, unknown>;
  const oa = (providers.openai && typeof providers.openai === 'object'
    ? providers.openai
    : {}) as Record<string, unknown>;
  const volc = (providers.volcengine_doubao && typeof providers.volcengine_doubao === 'object'
    ? providers.volcengine_doubao
    : {}) as Record<string, unknown>;
  const xf = (providers.xfyun && typeof providers.xfyun === 'object'
    ? providers.xfyun
    : {}) as Record<string, unknown>;
  const routing = (obj.routing && typeof obj.routing === 'object'
    ? obj.routing
    : {}) as Record<string, unknown>;

  const validTypes = new Set<CustomGatewayType>(
    CUSTOM_GATEWAY_TYPE_CATALOG.map((item) => item.type)
  );
  const seenGatewayIds = new Set<string>();
  const customGateways: CustomAiGateway[] = [];
  if (Array.isArray(obj.customGateways)) {
    for (const rawGw of obj.customGateways) {
      if (!rawGw || typeof rawGw !== 'object') continue;
      const g = rawGw as Record<string, unknown>;
      const rawId = typeof g.id === 'string' ? g.id.trim() : '';
      if (!isCustomGatewayId(rawId) || seenGatewayIds.has(rawId)) continue;
      const gwType: CustomGatewayType = validTypes.has(g.type as CustomGatewayType)
        ? (g.type as CustomGatewayType)
        : 'openai_compatible';
      const meta = getCustomGatewayTypeMeta(gwType);
      seenGatewayIds.add(rawId);
      customGateways.push({
        id: rawId,
        name:
          typeof g.name === 'string' && g.name.trim() ? g.name.trim() : meta.defaultName,
        type: gwType,
        apiKey: typeof g.apiKey === 'string' ? g.apiKey : '',
        baseUrl:
          typeof g.baseUrl === 'string' && g.baseUrl.trim()
            ? g.baseUrl.trim()
            : meta.defaultBaseUrl,
        model:
          typeof g.model === 'string' && g.model.trim()
            ? g.model.trim()
            : meta.defaultModel,
        volcAppId: typeof g.volcAppId === 'string' ? g.volcAppId : '',
        volcAccessToken: typeof g.volcAccessToken === 'string' ? g.volcAccessToken : '',
        volcSsdVersion: g.volcSsdVersion === '300' ? '300' : '200',
        createdAt: typeof g.createdAt === 'string' ? g.createdAt : undefined,
      });
    }
  }

  const findNormalizedGateway = (id: unknown): CustomAiGateway | undefined =>
    typeof id === 'string' && isCustomGatewayId(id)
      ? customGateways.find((gw) => gw.id === id)
      : undefined;

  const rawAsrGw = findNormalizedGateway(routing.asrProvider);
  const asrProvider: AsrFeatureProvider =
    routing.asrProvider === 'deepseek' ||
    routing.asrProvider === 'volcengine_doubao' ||
    routing.asrProvider === 'xfyun' ||
    routing.asrProvider === 'local_sensevoice'
      ? routing.asrProvider
      : rawAsrGw &&
          getCustomGatewayTypeMeta(rawAsrGw.type).supportedFeatures.includes('asr_transcribe')
        ? rawAsrGw.id
        : def.routing.asrProvider;

  const normalizeLlmProvider = (val: unknown, fallback: LlmFeatureProvider): LlmFeatureProvider => {
    if (val === 'local_only' || val === 'deepseek' || val === 'gemini' || val === 'openai') {
      return val;
    }
    const gw = findNormalizedGateway(val);
    if (gw && gw.type !== 'volcengine_doubao') {
      return gw.id;
    }
    return fallback;
  };

  return {
    version: 1,
    byokEnabled: Boolean(obj.byokEnabled),
    customGateways,
    providers: {
      deepseek: {
        apiKey: typeof ds.apiKey === 'string' ? ds.apiKey : def.providers.deepseek.apiKey,
        asrBaseUrl:
          typeof ds.asrBaseUrl === 'string' && ds.asrBaseUrl.trim()
            ? ds.asrBaseUrl
            : def.providers.deepseek.asrBaseUrl,
        llmBaseUrl:
          typeof ds.llmBaseUrl === 'string' && ds.llmBaseUrl.trim()
            ? ds.llmBaseUrl
            : def.providers.deepseek.llmBaseUrl,
        model:
          typeof ds.model === 'string' && ds.model.trim()
            ? ds.model
            : def.providers.deepseek.model,
      },
      gemini: {
        apiKey: typeof gm.apiKey === 'string' ? gm.apiKey : def.providers.gemini.apiKey,
        model:
          typeof gm.model === 'string' && gm.model.trim()
            ? gm.model
            : def.providers.gemini.model,
      },
      openai: {
        apiKey: typeof oa.apiKey === 'string' ? oa.apiKey : def.providers.openai.apiKey,
        baseUrl:
          typeof oa.baseUrl === 'string' && oa.baseUrl.trim()
            ? oa.baseUrl
            : def.providers.openai.baseUrl,
        model:
          typeof oa.model === 'string' && oa.model.trim()
            ? oa.model
            : def.providers.openai.model,
      },
      volcengine_doubao: {
        volcApiKey:
          typeof volc.volcApiKey === 'string'
            ? volc.volcApiKey
            : def.providers.volcengine_doubao.volcApiKey,
        volcAccessKeyId:
          typeof volc.volcAccessKeyId === 'string'
            ? volc.volcAccessKeyId
            : def.providers.volcengine_doubao.volcAccessKeyId,
        volcSecretAccessKey:
          typeof volc.volcSecretAccessKey === 'string'
            ? volc.volcSecretAccessKey
            : def.providers.volcengine_doubao.volcSecretAccessKey,
        volcAppId:
          typeof volc.volcAppId === 'string'
            ? volc.volcAppId
            : def.providers.volcengine_doubao.volcAppId,
        volcAccessToken:
          typeof volc.volcAccessToken === 'string'
            ? volc.volcAccessToken
            : def.providers.volcengine_doubao.volcAccessToken,
        volcSsdVersion: volc.volcSsdVersion === '300' ? '300' : '200',
        volcUsername:
          typeof volc.volcUsername === 'string'
            ? volc.volcUsername
            : def.providers.volcengine_doubao.volcUsername,
        volcAccountId:
          typeof volc.volcAccountId === 'string'
            ? volc.volcAccountId
            : def.providers.volcengine_doubao.volcAccountId,
      },
      xfyun: {
        accent:
          typeof xf.accent === 'string' && xf.accent.trim()
            ? xf.accent.trim()
            : def.providers.xfyun.accent,
        enableVoiceprint:
          typeof xf.enableVoiceprint === 'boolean'
            ? xf.enableVoiceprint
            : def.providers.xfyun.enableVoiceprint,
      },
    },
    routing: {
      asrProvider,
      asrFallbackToLocal:
        typeof routing.asrFallbackToLocal === 'boolean'
          ? routing.asrFallbackToLocal
          : def.routing.asrFallbackToLocal,
      enableSingleFileSpeakerSep:
        typeof routing.enableSingleFileSpeakerSep === 'boolean'
          ? routing.enableSingleFileSpeakerSep
          : def.routing.enableSingleFileSpeakerSep,
      analysisProvider: normalizeLlmProvider(
        routing.analysisProvider,
        def.routing.analysisProvider
      ),
      shownotesProvider: normalizeLlmProvider(
        routing.shownotesProvider,
        def.routing.shownotesProvider
      ),
      liveCorrectionProvider: normalizeLlmProvider(
        routing.liveCorrectionProvider,
        def.routing.liveCorrectionProvider
      ),
      transcriptOptimizeProvider: normalizeLlmProvider(
        routing.transcriptOptimizeProvider,
        def.routing.transcriptOptimizeProvider
      ),
    },
  };
}

let cachedPlatformConfig: AiPlatformConfig | null = null;
let cachedAllowByok = false;

export function setCachedAllowByok(allow: boolean): void {
  cachedAllowByok = Boolean(allow);
}

export function getCachedAllowByok(): boolean {
  return cachedAllowByok;
}

export function getCachedAiPlatformConfig(): AiPlatformConfig | null {
  return cachedPlatformConfig;
}

export function setCachedAiPlatformConfig(config: AiPlatformConfig): void {
  cachedPlatformConfig = config;
}

function isTauriEnv(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export async function getAiPlatformStorageDisplayPath(): Promise<string> {
  if (isTauriEnv()) {
    try {
      return await invoke<string>('get_local_ai_config_path');
    } catch {
      return '~/.tapwave/ai_config.json';
    }
  }
  return '浏览器本地存储 (localStorage，仅限本机)';
}

export async function loadAiPlatformConfigLocal(): Promise<AiPlatformConfig> {
  let parsed: unknown = null;
  if (isTauriEnv()) {
    try {
      const raw = await invoke<string>('load_local_ai_config');
      parsed = raw ? JSON.parse(raw) : {};
    } catch {
      parsed = {};
    }
  } else if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(BROWSER_STORAGE_KEY);
      parsed = raw ? JSON.parse(raw) : {};
    } catch {
      parsed = {};
    }
  }
  const normalized = normalizeAiPlatformConfig(parsed);
  cachedPlatformConfig = normalized;
  return normalized;
}

export async function saveAiPlatformConfigLocal(
  config: AiPlatformConfig
): Promise<{ path: string; config: AiPlatformConfig }> {
  const normalized = normalizeAiPlatformConfig(config);
  cachedPlatformConfig = normalized;
  const jsonStr = JSON.stringify(normalized, null, 2);

  if (isTauriEnv()) {
    const savedPath = await invoke<string>('save_local_ai_config', {
      configJson: jsonStr,
    });
    return { path: savedPath, config: normalized };
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(BROWSER_STORAGE_KEY, jsonStr);
  }
  return { path: '浏览器本地存储 (localStorage)', config: normalized };
}

export function maskSecretKey(secret: string): string {
  const clean = secret.trim();
  if (!clean) return '未配置';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••••${clean.slice(-4)}`;
}

export interface BackendAiProviderStatus {
  provider: string;
  displayName: string;
  enabled: boolean;
  configured: boolean;
  defaultModel?: string;
}

export async function fetchBackendAiProvidersStatus(
  baseUrl?: string
): Promise<BackendAiProviderStatus[] | null> {
  const target = (baseUrl ?? getCloudBaseUrl()).replace(/\/+$/, '');
  if (!target) return null;
  try {
    const resp = await fetch(`${target}/api/ai/providers`);
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      ok?: boolean;
      providers?: BackendAiProviderStatus[];
    };
    return Array.isArray(data.providers) ? data.providers : null;
  } catch {
    return null;
  }
}

export function hasProviderCredentials(
  _config: AiPlatformConfig,
  _providerId: AiProviderId
): boolean {
  // 统一使用后端接口托管密钥，客户端无需填写 Key
  return true;
}

export function isOpenAiEnabledInConfig(
  config: AiPlatformConfig | undefined | null,
  allowByok: boolean = getCachedAllowByok()
): boolean {
  if (!config || !allowByok) return false;
  if (config.providers.openai.apiKey.trim()) return true;
  if (
    config.routing.analysisProvider === 'openai' ||
    config.routing.shownotesProvider === 'openai' ||
    config.routing.liveCorrectionProvider === 'openai' ||
    config.routing.transcriptOptimizeProvider === 'openai'
  ) {
    return true;
  }
  return (config.customGateways ?? []).some((gw) => gw.type === 'openai_compatible');
}

export function isFeatureUsingProvider(
  config: AiPlatformConfig,
  featureId: AiFeatureId,
  providerId: AiProviderSelectionId
): boolean {
  if (isCustomGatewayId(providerId)) {
    const gw = getCustomGatewayById(config, providerId);
    if (!gw) return false;
    switch (featureId) {
      case 'asr_transcribe':
        return config.routing.asrProvider === providerId;
      case 'speaker_separation':
        return (
          gw.type === 'volcengine_doubao' &&
          config.routing.asrProvider === providerId &&
          config.routing.enableSingleFileSpeakerSep
        );
      case 'transcript_analysis':
        return config.routing.analysisProvider === providerId;
      case 'shownotes_generate':
        return config.routing.shownotesProvider === providerId;
      case 'live_correction':
        return config.routing.liveCorrectionProvider === providerId;
      case 'transcript_optimize':
        return config.routing.transcriptOptimizeProvider === providerId;
    }
  }

  switch (featureId) {
    case 'asr_transcribe':
      return config.routing.asrProvider === providerId;
    case 'speaker_separation': {
      const activeAsr = config.routing.asrProvider;
      const activeAsrGw = isCustomGatewayId(activeAsr)
        ? getCustomGatewayById(config, activeAsr)
        : null;
      const isCloudSpeakerSepActive =
        (activeAsr === 'volcengine_doubao' ||
          activeAsr === 'xfyun' ||
          activeAsrGw?.type === 'volcengine_doubao') &&
        config.routing.enableSingleFileSpeakerSep;
      if (providerId === 'volcengine_doubao' || providerId === 'xfyun') {
        return activeAsr === providerId && config.routing.enableSingleFileSpeakerSep;
      }
      if (providerId === 'local_sensevoice') {
        return !isCloudSpeakerSepActive;
      }
      return false;
    }
    case 'transcript_analysis':
      if (providerId === 'local_sensevoice') {
        return config.routing.analysisProvider === 'local_only';
      }
      return config.routing.analysisProvider === providerId;
    case 'shownotes_generate':
      if (providerId === 'local_sensevoice') {
        return config.routing.shownotesProvider === 'local_only';
      }
      return config.routing.shownotesProvider === providerId;
    case 'live_correction':
      if (providerId === 'local_sensevoice') {
        return config.routing.liveCorrectionProvider === 'local_only';
      }
      return config.routing.liveCorrectionProvider === providerId;
    case 'transcript_optimize':
      if (providerId === 'local_sensevoice') {
        return config.routing.transcriptOptimizeProvider === 'local_only';
      }
      return config.routing.transcriptOptimizeProvider === providerId;
  }
}

export function toggleFeatureForProvider(
  config: AiPlatformConfig,
  featureId: AiFeatureId,
  providerId: AiProviderSelectionId
): AiPlatformConfig {
  const next: AiPlatformConfig = {
    ...config,
    routing: { ...config.routing },
  };
  const currentlyActive = isFeatureUsingProvider(config, featureId, providerId);

  if (isCustomGatewayId(providerId)) {
    const gw = getCustomGatewayById(config, providerId);
    if (!gw) return next;
    const meta = getCustomGatewayTypeMeta(gw.type);
    if (!meta.supportedFeatures.includes(featureId)) return next;

    switch (featureId) {
      case 'asr_transcribe':
        next.routing.asrProvider = currentlyActive ? 'local_sensevoice' : providerId;
        break;
      case 'speaker_separation':
        if (gw.type === 'volcengine_doubao') {
          if (currentlyActive) {
            next.routing.enableSingleFileSpeakerSep = false;
          } else {
            next.routing.asrProvider = providerId;
            next.routing.enableSingleFileSpeakerSep = true;
          }
        }
        break;
      case 'transcript_analysis':
        next.routing.analysisProvider = currentlyActive ? 'local_only' : providerId;
        break;
      case 'shownotes_generate':
        next.routing.shownotesProvider = currentlyActive ? 'local_only' : providerId;
        break;
      case 'live_correction':
        next.routing.liveCorrectionProvider = currentlyActive ? 'local_only' : providerId;
        break;
      case 'transcript_optimize':
        next.routing.transcriptOptimizeProvider = currentlyActive ? 'local_only' : providerId;
        break;
    }
    return next;
  }

  switch (featureId) {
    case 'asr_transcribe':
      if (
        providerId === 'local_sensevoice' ||
        providerId === 'deepseek' ||
        providerId === 'volcengine_doubao' ||
        providerId === 'xfyun'
      ) {
        next.routing.asrProvider =
          currentlyActive && providerId !== 'local_sensevoice'
            ? 'local_sensevoice'
            : providerId;
      }
      break;
    case 'speaker_separation':
      if (providerId === 'volcengine_doubao' || providerId === 'xfyun') {
        if (currentlyActive) {
          next.routing.enableSingleFileSpeakerSep = false;
        } else {
          next.routing.asrProvider = providerId;
          next.routing.enableSingleFileSpeakerSep = true;
        }
      } else if (providerId === 'local_sensevoice') {
        next.routing.enableSingleFileSpeakerSep = !currentlyActive;
      }
      break;
    case 'transcript_analysis':
      if (providerId === 'local_sensevoice') {
        next.routing.analysisProvider = 'local_only';
      } else if (providerId === 'deepseek' || providerId === 'gemini' || providerId === 'openai') {
        next.routing.analysisProvider = currentlyActive ? 'local_only' : providerId;
      }
      break;
    case 'shownotes_generate':
      if (providerId === 'local_sensevoice') {
        next.routing.shownotesProvider = 'local_only';
      } else if (providerId === 'deepseek' || providerId === 'gemini' || providerId === 'openai') {
        next.routing.shownotesProvider = currentlyActive ? 'local_only' : providerId;
      }
      break;
    case 'live_correction':
      if (providerId === 'local_sensevoice') {
        next.routing.liveCorrectionProvider = 'local_only';
      } else if (providerId === 'deepseek' || providerId === 'gemini' || providerId === 'openai') {
        next.routing.liveCorrectionProvider = currentlyActive ? 'local_only' : providerId;
      }
      break;
    case 'transcript_optimize':
      if (providerId === 'local_sensevoice') {
        next.routing.transcriptOptimizeProvider = 'local_only';
      } else if (providerId === 'deepseek' || providerId === 'gemini' || providerId === 'openai') {
        next.routing.transcriptOptimizeProvider = currentlyActive ? 'local_only' : providerId;
      }
      break;
  }
  return next;
}

export function buildAsrConfigFromPlatform(
  config: AiPlatformConfig,
  existing?: AsrConfig,
  options?: { allowByok?: boolean }
): AsrConfig {
  const v = config.providers.volcengine_doubao;
  const ds = config.providers.deepseek;
  const allowStudioByok = Boolean(options?.allowByok ?? cachedAllowByok);
  const useByok = Boolean(allowStudioByok && config.byokEnabled);
  const authToken = loadAccountSession()?.token?.trim() || existing?.authToken?.trim() || '';

  if (isCustomGatewayId(config.routing.asrProvider)) {
    const gw = getCustomGatewayById(config, config.routing.asrProvider);
    if (gw && allowStudioByok && hasCustomGatewayCredentials(gw)) {
      if (gw.type === 'volcengine_doubao') {
        return {
          ...(existing ?? {}),
          provider: 'volcengine_doubao',
          apiKey: '',
          baseUrl: '',
          model: existing?.model ?? '',
          fallbackToLocal: config.routing.asrFallbackToLocal,
          volcApiKey: '',
          volcAccessKeyId: '',
          volcSecretAccessKey: '',
          volcAppId: gw.volcAppId?.trim() || '',
          volcAccessToken: gw.volcAccessToken?.trim() || '',
          volcSsdVersion: gw.volcSsdVersion === '300' ? '300' : '200',
          volcUsername: '',
          volcAccountId: '',
          enableSingleFileSpeakerSep: config.routing.enableSingleFileSpeakerSep,
          cloudProxyUrl: getCloudBaseUrl(),
          authToken: authToken || undefined,
          allowByok: true,
          customGatewayName: gw.name,
        };
      }
      if (gw.type === 'deepseek') {
        return {
          ...(existing ?? {}),
          provider: 'deepseek',
          apiKey: gw.apiKey.trim(),
          baseUrl: gw.baseUrl.trim().replace(/\/v1\/?$/, '') || 'https://api.deepseek.com',
          model: gw.model.trim() || existing?.model || '',
          fallbackToLocal: config.routing.asrFallbackToLocal,
          enableSingleFileSpeakerSep: config.routing.enableSingleFileSpeakerSep,
          cloudProxyUrl: getCloudBaseUrl(),
          authToken: authToken || undefined,
          allowByok: true,
          customGatewayName: gw.name,
        };
      }
    }
    return {
      ...(existing ?? {}),
      provider: 'local_sensevoice',
      apiKey: '',
      baseUrl: '',
      model: existing?.model ?? '',
      fallbackToLocal: config.routing.asrFallbackToLocal,
      enableSingleFileSpeakerSep: config.routing.enableSingleFileSpeakerSep,
      cloudProxyUrl: getCloudBaseUrl(),
      authToken: authToken || undefined,
      allowByok: false,
    };
  }

  return {
    ...(existing ?? {}),
    provider: config.routing.asrProvider,
    apiKey: useByok ? ds.apiKey.trim() : '',
    baseUrl: ds.asrBaseUrl.trim() || 'https://api.deepseek.com',
    model: existing?.model ?? '',
    fallbackToLocal: config.routing.asrFallbackToLocal,
    volcApiKey: useByok ? v.volcApiKey.trim() : '',
    volcAccessKeyId: useByok ? v.volcAccessKeyId.trim() : '',
    volcSecretAccessKey: useByok ? v.volcSecretAccessKey.trim() : '',
    volcAppId: useByok ? v.volcAppId.trim() : '',
    volcAccessToken: useByok ? v.volcAccessToken.trim() : '',
    volcSsdVersion: v.volcSsdVersion,
    volcUsername: useByok ? v.volcUsername.trim() : '',
    volcAccountId: useByok ? v.volcAccountId.trim() : '',
    xfyunAccent: existing?.xfyunAccent ?? config.providers.xfyun.accent,
    enableSingleFileSpeakerSep: config.routing.enableSingleFileSpeakerSep,
    cloudProxyUrl: getCloudBaseUrl(),
    authToken: authToken || undefined,
    allowByok: useByok,
  };
}

export function buildLlmConfigForFeature(
  config: AiPlatformConfig,
  feature: 'transcript_analysis' | 'shownotes_generate' | 'live_correction' | 'transcript_optimize',
  fallback?: LlmConfig,
  options?: { allowByok?: boolean }
): LlmConfig & { forceLocalOnly?: boolean } {
  const chosen =
    feature === 'transcript_analysis'
      ? config.routing.analysisProvider
      : feature === 'shownotes_generate'
      ? config.routing.shownotesProvider
      : feature === 'transcript_optimize'
      ? config.routing.transcriptOptimizeProvider
      : config.routing.liveCorrectionProvider;

  if (chosen === 'local_only') {
    return {
      provider: fallback?.provider ?? 'deepseek',
      apiKey: '',
      baseUrl: '',
      model: '',
      forceLocalOnly: true,
    };
  }
  const authToken = loadAccountSession()?.token?.trim() || fallback?.authToken?.trim() || '';
  const allowStudioByok = Boolean(options?.allowByok ?? cachedAllowByok);
  const canByok = Boolean(allowStudioByok && config.byokEnabled);

  if (isCustomGatewayId(chosen)) {
    const gw = getCustomGatewayById(config, chosen);
    if (gw && allowStudioByok && gw.apiKey.trim()) {
      const meta = getCustomGatewayTypeMeta(gw.type);
      const runtimeProvider: LlmConfig['provider'] =
        gw.type === 'openai_compatible'
          ? 'openai'
          : gw.type === 'gemini'
            ? 'gemini'
            : gw.type === 'anthropic'
              ? 'anthropic'
              : 'deepseek';
      return {
        provider: runtimeProvider,
        apiKey: gw.apiKey.trim(),
        baseUrl: gw.baseUrl.trim() || meta.defaultBaseUrl,
        model: gw.model.trim() || meta.defaultModel,
        cloudProxyUrl: getCloudBaseUrl(),
        preferCloudProxy: false,
        authToken: authToken || undefined,
        allowByok: true,
        customGatewayName: gw.name,
      };
    }
    return {
      provider: 'deepseek',
      apiKey: '',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      cloudProxyUrl: getCloudBaseUrl(),
      preferCloudProxy: true,
      authToken: authToken || undefined,
      allowByok: false,
    };
  }

  if (chosen === 'gemini') {
    const key = canByok ? config.providers.gemini.apiKey.trim() : '';
    const activeByok = canByok && key.length > 0;
    return {
      provider: 'gemini',
      apiKey: key,
      baseUrl: '',
      model: config.providers.gemini.model.trim() || 'gemini-2.5-flash',
      cloudProxyUrl: getCloudBaseUrl(),
      preferCloudProxy: !activeByok,
      authToken: authToken || undefined,
      allowByok: activeByok,
    };
  }
  if (chosen === 'openai') {
    const key = canByok ? config.providers.openai.apiKey.trim() : '';
    const activeByok = canByok && key.length > 0;
    return {
      provider: 'openai',
      apiKey: key,
      baseUrl: config.providers.openai.baseUrl.trim() || 'https://api.openai.com/v1',
      model: config.providers.openai.model.trim() || 'gpt-4o-mini',
      cloudProxyUrl: getCloudBaseUrl(),
      preferCloudProxy: !activeByok,
      authToken: authToken || undefined,
      allowByok: activeByok,
    };
  }
  const dsKey = canByok ? config.providers.deepseek.apiKey.trim() : '';
  const activeDsByok = canByok && dsKey.length > 0;
  return {
    provider: 'deepseek',
    apiKey: dsKey,
    baseUrl: config.providers.deepseek.llmBaseUrl.trim() || 'https://api.deepseek.com/v1',
    model: config.providers.deepseek.model.trim() || 'deepseek-chat',
    cloudProxyUrl: getCloudBaseUrl(),
    preferCloudProxy: !activeDsByok,
    authToken: authToken || undefined,
    allowByok: activeDsByok,
  };
}

export function applyPlatformConfigToProjectState(
  state: PodcastProjectState,
  config: AiPlatformConfig,
  options?: { allowByok?: boolean }
): PodcastProjectState {
  const nextAsr = buildAsrConfigFromPlatform(config, state.asrConfig, options);
  const nextLlm = buildLlmConfigForFeature(config, 'transcript_analysis', state.llmConfig, options);
  return {
    ...state,
    asrConfig: nextAsr,
    llmConfig: {
      provider: nextLlm.provider,
      apiKey: nextLlm.apiKey,
      baseUrl: nextLlm.baseUrl,
      model: nextLlm.model,
      cloudProxyUrl: nextLlm.cloudProxyUrl || getCloudBaseUrl(),
      preferCloudProxy: nextLlm.preferCloudProxy ?? true,
      authToken: loadAccountSession()?.token?.trim() || nextLlm.authToken?.trim() || undefined,
      allowByok: Boolean(nextLlm.allowByok),
    },
  };
}

export function clearAllAiPlatformSecrets(config: AiPlatformConfig): AiPlatformConfig {
  return {
    ...config,
    customGateways: (config.customGateways ?? []).map((gw) => ({
      ...gw,
      apiKey: '',
      volcAppId: '',
      volcAccessToken: '',
    })),
    providers: {
      deepseek: { ...config.providers.deepseek, apiKey: '' },
      gemini: { ...config.providers.gemini, apiKey: '' },
      openai: { ...config.providers.openai, apiKey: '' },
      volcengine_doubao: {
        ...config.providers.volcengine_doubao,
        volcApiKey: '',
        volcAccessKeyId: '',
        volcSecretAccessKey: '',
        volcAppId: '',
        volcAccessToken: '',
      },
      xfyun: {
        ...config.providers.xfyun,
      },
    },
  };
}

export function countConfiguredProviders(config: AiPlatformConfig): number {
  let active = 0;
  if (config.routing.asrProvider !== 'local_sensevoice') active += 1;
  if (config.routing.analysisProvider !== 'local_only') active += 1;
  if (config.routing.shownotesProvider !== 'local_only') active += 1;
  if (config.routing.liveCorrectionProvider !== 'local_only') active += 1;
  if (config.routing.transcriptOptimizeProvider !== 'local_only') active += 1;
  return active;
}

/** 移除指定云端平台的凭据，并将指向该平台的功能路由重置为本地默认 */
export function removeProviderCredentials(
  config: AiPlatformConfig,
  providerId: AiProviderId
): AiPlatformConfig {
  if (providerId === 'local_sensevoice') return config;

  const nextProviders = { ...config.providers };
  if (providerId === 'deepseek') {
    nextProviders.deepseek = { ...nextProviders.deepseek, apiKey: '' };
  } else if (providerId === 'gemini') {
    nextProviders.gemini = { ...nextProviders.gemini, apiKey: '' };
  } else if (providerId === 'openai') {
    nextProviders.openai = { ...nextProviders.openai, apiKey: '' };
  } else if (providerId === 'volcengine_doubao') {
    nextProviders.volcengine_doubao = {
      ...nextProviders.volcengine_doubao,
      volcApiKey: '',
      volcAccessKeyId: '',
      volcSecretAccessKey: '',
      volcAppId: '',
      volcAccessToken: '',
      volcUsername: '',
      volcAccountId: '',
    };
  }

  const nextRouting = { ...config.routing };
  if (nextRouting.asrProvider === providerId) {
    nextRouting.asrProvider = 'local_sensevoice';
  }
  if (providerId === 'volcengine_doubao') {
    nextRouting.enableSingleFileSpeakerSep = false;
  }
  if (nextRouting.analysisProvider === providerId) {
    nextRouting.analysisProvider = 'local_only';
  }
  if (nextRouting.shownotesProvider === providerId) {
    nextRouting.shownotesProvider = 'local_only';
  }
  if (nextRouting.liveCorrectionProvider === providerId) {
    nextRouting.liveCorrectionProvider = 'local_only';
  }
  if (nextRouting.transcriptOptimizeProvider === providerId) {
    nextRouting.transcriptOptimizeProvider = 'local_only';
  }

  return {
    ...config,
    providers: nextProviders,
    routing: nextRouting,
  };
}
