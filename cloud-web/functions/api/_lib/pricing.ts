import { AiPricingRule, AiProviderId } from '../../../src/types/cloud';

export const DEFAULT_USD_TO_CNY = 7.25;

export const DEFAULT_PRICING_RULES: AiPricingRule[] = [
  {
    id: 'deepseek:deepseek-chat',
    provider: 'deepseek',
    model: 'deepseek-chat',
    displayName: 'DeepSeek-V3 / Chat',
    unitType: 'tokens',
    inputPriceUsdPer1m: 0.27,
    outputPriceUsdPer1m: 1.10,
    audioPriceUsdPerMin: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'deepseek:deepseek-reasoner',
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    displayName: 'DeepSeek-R1 / Reasoner',
    unitType: 'tokens',
    inputPriceUsdPer1m: 0.55,
    outputPriceUsdPer1m: 2.19,
    audioPriceUsdPerMin: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'deepseek:asr',
    provider: 'deepseek',
    model: 'deepseek-asr',
    displayName: 'DeepSeek 云端 ASR 转写',
    unitType: 'audio_minute',
    inputPriceUsdPer1m: 0,
    outputPriceUsdPer1m: 0,
    audioPriceUsdPerMin: 0.006,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'gemini:gemini-2.5-flash',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    displayName: 'Gemini 2.5 Flash',
    unitType: 'tokens',
    inputPriceUsdPer1m: 0.15,
    outputPriceUsdPer1m: 0.60,
    audioPriceUsdPerMin: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'gemini:gemini-2.5-pro',
    provider: 'gemini',
    model: 'gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro',
    unitType: 'tokens',
    inputPriceUsdPer1m: 1.25,
    outputPriceUsdPer1m: 10.0,
    audioPriceUsdPerMin: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'openai:gpt-4o-mini',
    provider: 'openai',
    model: 'gpt-4o-mini',
    displayName: 'OpenAI GPT-4o mini',
    unitType: 'tokens',
    inputPriceUsdPer1m: 0.15,
    outputPriceUsdPer1m: 0.60,
    audioPriceUsdPerMin: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'openai:gpt-4o',
    provider: 'openai',
    model: 'gpt-4o',
    displayName: 'OpenAI GPT-4o',
    unitType: 'tokens',
    inputPriceUsdPer1m: 2.50,
    outputPriceUsdPer1m: 10.0,
    audioPriceUsdPerMin: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'volcengine_doubao:asr',
    provider: 'volcengine_doubao',
    model: 'volcengine-asr',
    displayName: '火山引擎豆包语音识别',
    unitType: 'audio_minute',
    inputPriceUsdPer1m: 0,
    outputPriceUsdPer1m: 0,
    audioPriceUsdPerMin: 0.008,
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'local_sensevoice:sensevoice-small',
    provider: 'local_sensevoice',
    model: 'sensevoice-small',
    displayName: '本地 SenseVoice（零云端成本）',
    unitType: 'audio_minute',
    inputPriceUsdPer1m: 0,
    outputPriceUsdPer1m: 0,
    audioPriceUsdPerMin: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

export function estimateCostFromRules(
  params: {
    provider: AiProviderId;
    model: string;
    inputTokens: number;
    outputTokens: number;
    audioDurationSec: number;
  },
  rules: AiPricingRule[],
  usdToCny: number
): { costUsd: number; costCny: number } {
  const provider = params.provider;
  const modelLower = (params.model || '').toLowerCase();

  let matched = rules.find(
    (r) => r.provider === provider && r.model.toLowerCase() === modelLower
  );
  if (!matched) {
    matched = rules.find(
      (r) =>
        r.provider === provider &&
        (modelLower.includes(r.model.toLowerCase()) || r.model.toLowerCase().includes(modelLower))
    );
  }
  if (!matched) {
    matched = rules.find((r) => r.provider === provider);
  }

  if (!matched) {
    return { costUsd: 0, costCny: 0 };
  }

  let costUsd = 0;
  if (matched.unitType === 'audio_minute' || params.audioDurationSec > 0) {
    const audioCost = (Math.max(0, params.audioDurationSec) / 60) * matched.audioPriceUsdPerMin;
    const tokenCost =
      (Math.max(0, params.inputTokens) / 1_000_000) * matched.inputPriceUsdPer1m +
      (Math.max(0, params.outputTokens) / 1_000_000) * matched.outputPriceUsdPer1m;
    costUsd = audioCost + tokenCost;
  } else {
    costUsd =
      (Math.max(0, params.inputTokens) / 1_000_000) * matched.inputPriceUsdPer1m +
      (Math.max(0, params.outputTokens) / 1_000_000) * matched.outputPriceUsdPer1m;
  }

  const roundedUsd = Number(costUsd.toFixed(6));
  const roundedCny = Number((roundedUsd * usdToCny).toFixed(6));
  return { costUsd: roundedUsd, costCny: roundedCny };
}
