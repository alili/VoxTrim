export const PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek 深度求索',
  gemini: 'Google Gemini',
  openai: 'OpenAI',
  volcengine_doubao: '火山引擎豆包',
  xfyun: '科大讯飞（听写 + 声纹）',
  local_sensevoice: '本地 SenseVoice',
};

const MODEL_CN_MAP: Record<string, string> = {
  'deepseek-chat': 'DeepSeek V3 对话模型',
  'deepseek-reasoner': 'DeepSeek R1 深度推理模型',
  'gemini-2.5-flash': 'Gemini 2.5 Flash 极速多模态模型',
  'gemini-2.5-pro': 'Gemini 2.5 Pro 旗舰多模态模型',
  'gemini-2.0-flash': 'Gemini 2.0 Flash 轻量多模态模型',
  'gemini-1.5-pro': 'Gemini 1.5 Pro 长文本模型',
  'gpt-4o': 'GPT-4o 全能多模态模型',
  'gpt-4o-mini': 'GPT-4o Mini 高性价比模型',
  'gpt-4.1': 'GPT-4.1 旗舰对话模型',
  'gpt-4.1-mini': 'GPT-4.1 Mini 轻量模型',
  'o3-mini': 'OpenAI o3-mini 推理模型',
  'whisper-1': 'OpenAI Whisper 语音识别',
  'doubao-seed-asr': '豆包录音文件极速语音识别',
  'doubao-asr': '豆包大模型语音识别',
  'doubao-pro-32k': '豆包 Pro 长文本对话模型',
  'doubao-1.5-pro-32k': '豆包 1.5 Pro 对话模型',
  'xfyun-iat': '讯飞实时语音听写引擎',
  'xfyun-voiceprint': '讯飞声纹特征提取与检索',
  'sensevoice-small': '本地 SenseVoice 离线语音识别',
  'paraformer-zh': '本地 Paraformer 中文语音识别',
};

export function getModelCnDescription(provider?: string, model?: string): string {
  const m = String(model || '').trim();
  const p = String(provider || '').trim();
  if (m && MODEL_CN_MAP[m]) {
    return MODEL_CN_MAP[m];
  }
  const lower = m.toLowerCase();
  if (lower.includes('deepseek-reasoner') || lower.includes('r1')) return 'DeepSeek R1 推理模型';
  if (lower.includes('deepseek')) return 'DeepSeek 对话模型';
  if (lower.includes('gemini') && lower.includes('pro')) return 'Google Gemini Pro 模型';
  if (lower.includes('gemini') && lower.includes('flash')) return 'Google Gemini Flash 极速模型';
  if (lower.includes('gemini')) return 'Google Gemini 多模态模型';
  if (lower.includes('gpt-4o-mini')) return 'GPT-4o Mini 轻量模型';
  if (lower.includes('gpt-4o')) return 'GPT-4o 全能模型';
  if (lower.includes('whisper')) return 'Whisper 语音识别模型';
  if (lower.includes('doubao') && lower.includes('asr')) return '豆包大模型语音识别';
  if (lower.includes('doubao')) return '火山引擎豆包大模型';
  if (lower.includes('xfyun') || p === 'xfyun') return '科大讯飞语音/声纹引擎';
  if (lower.includes('sensevoice') || p === 'local_sensevoice') return '本地 SenseVoice 离线识别';
  if (p && PROVIDER_LABELS[p]) {
    return m ? `${PROVIDER_LABELS[p]} · ${m}` : PROVIDER_LABELS[p];
  }
  return m || '云端 AI 服务';
}

export const FEATURE_LABELS: Record<string, string> = {
  episode_plan_generate: 'AI 选题与访谈策划',
  asr_transcribe: '语音转写 ASR',
  speaker_separation: '说话人分离',
  live_asr: '实时录制转写',
  live_correction: '录制流式纠错',
  live_insight: '实时 AI 洞察',
  live_summary: '实时全场总结',
  live_minutes: '录制纪要分析',
  transcript_analysis: '节目摘要分析',
  shownotes_generate: 'Shownotes 生成',
  wechat_article_generate: '公众号长文生成与排版',
  live_speaker_analysis: '直播说话人分析',
};

export function getLocalTimezoneLabel(): string {
  const offsetMin = -new Date().getTimezoneOffset();
  if (offsetMin === 0) return 'UTC';
  const sign = offsetMin > 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return mm === 0 ? `UTC${sign}${hh}` : `UTC${sign}${hh}:${String(mm).padStart(2, '0')}`;
}

export function formatLocalDateTime(raw: string | null | undefined, includeSeconds = true): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '-';

  let normalized = trimmed;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
    normalized = `${trimmed.replace(' ', 'T')}Z`;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
    normalized = `${trimmed}Z`;
  }

  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) {
    return trimmed.replace('T', ' ').slice(0, includeSeconds ? 19 : 16);
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  const timePart = includeSeconds
    ? `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
    : `${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  return `${datePart} ${timePart}`;
}
