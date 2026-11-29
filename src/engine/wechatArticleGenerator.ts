import { PodcastProjectState } from '../types/podcast';
import { TimelineComputation } from './timelineEngine';
import { getCloudBaseUrl } from './cloudSyncClient';
import { loadAccountSession, notifyWalletBalanceChanged } from './accountAuth';
import { appendAiUsageRecord } from './aiUsageStore';
import {
  buildLlmConfigForFeature,
  getCachedAiPlatformConfig,
} from './aiPlatformConfig';

export type WeChatArticleStyleId =
  | 'viral_media'
  | 'objective_column'
  | 'story_dialogue'
  | 'dry_goods_guide';

export interface WeChatArticleStyleConfig {
  id: WeChatArticleStyleId;
  name: string;
  badge: string;
  desc: string;
  outlineRole: string;
  outlineRules: string;
  articleRole: string;
  articleRules: string;
  titleHint: string;
  digestHint: string;
  temperature: number;
}

export const WECHAT_ARTICLE_STYLES: WeChatArticleStyleConfig[] = [
  {
    id: 'viral_media',
    name: '自媒体网感 · 爆款推文',
    badge: '爆款推荐',
    desc: '首屏痛点钩子 · 口语活人感 · 短段呼吸感',
    outlineRole: '深谙微信生态与长文工作流的头部自媒体爆款主笔',
    outlineRules: `1. 【先定第一读者与文章类型】：锚定第一读者与主命题，不把无关主题硬塞进一篇文章。
2. 【首屏即处境】：模块 1 直接让读者看见自己的处境、常见误判与真实代价，绝不用“在最新一期节目中……”开场。
3. 【四类标题方法论】：按“冲突并置 / 反认知判断 / 具体对比 / 问题追问”提炼标题，正文可兑现，严禁编造数字。
4. 【忠实于本期文字稿】：所有观点、案例、数字和金句必须 100% 源自本次文字稿。`,
    articleRole: '深谙微信生态的头部自媒体主笔（兼具“活人感 + 强网感 + 克制真实”）',
    articleRules: `1. 【首屏 3 秒抓人】：开头直接切入读者正在经历的真实处境或误判，严禁出现“在最新一期节目中，主播们探讨了……”这类播报腔开场。
2. 【活人感与口语锚点】：适当自然穿插口语锚点拉近距离，专业词出现后下一句翻译成普通人听得懂的话。
3. 【手机端极简呼吸感排版】：普通正文单段不超过 88 个可见字符，按语义自然断句；区分【传播金句】（用 \`==金句高亮==\` 或 \`> 引用块\`）与【逻辑重点句】（仅用 \`**加粗**\`）。
4. 【严防 AI 味与说教反模式】：禁止“底层逻辑、闭环、抓手、赋能”等黑话，禁止“你需要理解”等上课腔，禁止写成一问一答剧本。`,
    titleHint: '网感爆款主标题（冲突并置/反认知判断/具体对比/问题追问，切忌官话）',
    digestHint: '90字以内网感导读（直击读者当下处境或误判，勾起点击欲）',
    temperature: 0.5,
  },
  {
    id: 'objective_column',
    name: '深度专栏 · 客观观察',
    badge: '客观视角',
    desc: '第三人称冷静观察 · 底层逻辑与深度思辨',
    outlineRole: '专注于内容提炼与行业洞察的深度专栏内容总监（纯客观第三方观察者视角）',
    outlineRules: `1. 【拒绝流水账与对谈摘要】：严禁设计为“谁说了什么”的会议纪要。
2. 【客观第三方视角】：严禁使用「我」「笔者」「个人」等第一人称代词！以痛点引出 -> 核心观点梳理 -> 第三方深度评论 -> 现实建议展开。
3. 【忠实于本期文字稿】：所有分析与对比维度严格依据本次文字稿。`,
    articleRole: '专注于深度解析与规律提炼的顶级专栏主笔与行业观察者',
    articleRules: `1. 【严禁对谈摘要】：绝不可写成“主播A说了什么、主播B说了什么”的流水账。
2. 【纯客观第三方视角】：全文严禁使用「我」「笔者」「个人」等第一人称代词！
3. 【必须包含独到评论与结构化表格】：深入拆解机制与实操建议，涉及多方案或利弊对比时输出标准 Markdown 表格。`,
    titleHint: '专业且有深度的主推标题（有穿透力，切忌口水化）',
    digestHint: '120字以内精彩导读（客观第三方视角概括核心反直觉认知，不用「我」）',
    temperature: 0.35,
  },
  {
    id: 'story_dialogue',
    name: '故事场景 · 案例共情',
    badge: '叙事温度',
    desc: '生活切片切入 · 案例叙事 · 温和点拨',
    outlineRole: '擅长用生活切片与人物故事讲透复杂逻辑的叙事型内容总监',
    outlineRules: `1. 【故事线与情绪弧线优先】：提取最有画面感、最真实的人物困境或案例作为主线。
2. 【先共情，再破局】：先落地具体人的具体困扰，再展开解法与启示。
3. 【忠实于本期文字稿】：所有故事原型与观点均严格来自本次文字稿。`,
    articleRole: '擅长非虚构叙事与情感洞察的微信公众号专栏作家',
    articleRules: `1. 【场景开篇，强代入感】：开篇用文字稿中最具画面感的真实场景或困惑切入。
2. 【细腻叙事 + 温和点拨】：行文温暖流畅，把道理藏在细节和转折里，避免干巴巴说教。
3. 【提炼金句】：用 ==高亮语法== 标注温暖有力量的洞察金句，文末给出清晰行动方向。`,
    titleHint: '故事感与共鸣感兼具的标题（有画面、有人物感，引发代入）',
    digestHint: '100字以内故事导读（引出核心困惑与破局瞬间）',
    temperature: 0.5,
  },
  {
    id: 'dry_goods_guide',
    name: '硬核干货 · 避坑清单',
    badge: '高效实战',
    desc: '结论前置 · 避坑红线 · 结构化对比表格',
    outlineRole: '极简高效的实战派知识架构师，擅长将长谈话拆解为可执行攻略清单',
    outlineRules: `1. 【结论前置，干货密度拉满】：去掉寒暄，直接结构化核心结论、判断标准、避坑红线与操作步骤。
2. 【强清单与表格规划】：明确可落地的 Checklist 或对比表格。
3. 【忠实于本期文字稿】：所有方法论与细节严格源自本次文字稿。`,
    articleRole: '追求极高信息密度与可操作性的实战派攻略主笔',
    articleRules: `1. 【开门见山，结论先行】：开篇直接点明本文能解决什么问题、避开哪几个坑。
2. 【高密度结构化拆解】：使用清晰编号列表、加粗关键词与 Markdown 对比表格，让读者 3 分钟看懂并照着做。
3. 【克制精炼】：语言利落精准，句句有信息量。`,
    titleHint: '直击痛点的硬核攻略标题（突出避坑/清单/指南等明确价值承诺）',
    digestHint: '100字以内干货导读（直白列出核心解决的问题与收获）',
    temperature: 0.3,
  },
];

export interface WeChatOutlineSection {
  section_number: string;
  heading: string;
  key_points: string[];
  has_table?: boolean;
  table_idea?: string;
  case_or_dialogue?: string;
  goal?: string;
}

export interface WeChatOutlineResult {
  selected_title: string;
  alternative_titles: string[];
  digest: string;
  golden_quotes: Array<{ speaker?: string; quote: string; note?: string }>;
  sections: WeChatOutlineSection[];
  outline_markdown: string;
}

export interface WeChatArticleResult {
  title: string;
  alternative_titles: string[];
  digest: string;
  golden_quotes: Array<{ speaker?: string; quote: string; context?: string }>;
  article_markdown: string;
  cta_text: string;
  changelog?: string;
}

export function safeParseWeChatJson<T = Record<string, unknown>>(raw: string): T | null {
  if (!raw || typeof raw !== 'string') return null;
  const str = raw.trim();
  try {
    return JSON.parse(str) as T;
  } catch {
    // ignore
  }
  const codeBlockMatch = str.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch?.[1]) {
    try {
      return JSON.parse(codeBlockMatch[1].trim()) as T;
    } catch {
      // ignore
    }
  }
  const firstBrace = str.indexOf('{');
  const lastBrace = str.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = str.slice(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(candidate) as T;
    } catch {
      try {
        const sanitized = candidate.replace(/[\u0000-\u001F\u007F-\u009F]/g, (c) =>
          c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : ''
        );
        return JSON.parse(sanitized) as T;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function extractTranscriptForWeChat(
  state: PodcastProjectState,
  _timeline: TimelineComputation
): string {
  const speakerMap = new Map<string, string>();
  for (const tr of state.tracks || []) {
    speakerMap.set(tr.id, tr.name);
  }
  const lines: string[] = [];

  for (const blk of state.blocks || []) {
    const text = (blk.tokens || [])
      .filter((t) => !t.deleted)
      .map((t) => t.text)
      .join('')
      .trim();
    if (!text) continue;
    const spName = speakerMap.get(blk.speakerId) || '发言人';
    lines.push(`【${spName}】：${text}`);
  }

  return lines.join('\n\n');
}

async function callCloudWeChatLlm(params: {
  state: PodcastProjectState;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
}): Promise<string> {
  const session = loadAccountSession();
  const baseUrl = getCloudBaseUrl().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('未配置云端服务地址，无法生成公众号长文');
  }
  if (!session?.token || session.provider === 'demo') {
    throw new Error('AUTH_401: 请先登录 Ultra 账号后使用公众号长文生成');
  }

  const platformCfg = getCachedAiPlatformConfig();
  const routedLlm = platformCfg
    ? buildLlmConfigForFeature(platformCfg, 'shownotes_generate', params.state.llmConfig)
    : params.state.llmConfig;
  const forceLocalOnly = Boolean('forceLocalOnly' in routedLlm && routedLlm.forceLocalOnly);
  const provider = forceLocalOnly ? 'deepseek' : routedLlm.provider || 'deepseek';
  const model =
    !forceLocalOnly && routedLlm.model?.trim()
      ? routedLlm.model.trim()
      : provider === 'gemini'
        ? 'gemini-2.5-flash'
        : provider === 'openai'
          ? 'gpt-4o-mini'
          : 'deepseek-chat';
  const apiKey =
    !forceLocalOnly && routedLlm.allowByok && routedLlm.apiKey?.trim()
      ? routedLlm.apiKey.trim()
      : undefined;

  const t0 = Date.now();
  if (apiKey) {
    if (provider === 'gemini') {
      const rawBase = (
        routedLlm.baseUrl?.trim() || 'https://generativelanguage.googleapis.com/v1beta'
      ).replace(/\/+$/, '');
      const geminiBase =
        rawBase.endsWith('/v1beta') || rawBase.endsWith('/v1') ? rawBase : `${rawBase}/v1beta`;
      const resp = await fetch(
        `${geminiBase}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: params.systemPrompt }] },
            contents: [{ parts: [{ text: params.userPrompt }] }],
            generationConfig: {
              temperature: params.temperature,
              responseMimeType: 'application/json',
            },
          }),
        }
      );
      const data = (await resp.json().catch(() => ({}))) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
        error?: { message?: string };
      };
      if (!resp.ok) {
        void appendAiUsageRecord({
          category: 'llm',
          feature: 'wechat_article_generate',
          provider,
          model,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          audioDurationSec: 0,
          latencyMs: Date.now() - t0,
          status: 'error',
          errorMessage: data.error?.message || `HTTP ${resp.status}`,
          pointsSpent: 0,
          projectName: params.state.projectTitle || '未命名播客',
        });
        throw new Error(data.error?.message || `Gemini 自定义网关请求失败 (HTTP ${resp.status})`);
      }
      const pTok = Number(data.usageMetadata?.promptTokenCount || 0);
      const cTok = Number(data.usageMetadata?.candidatesTokenCount || 0);
      const tTok = Number(data.usageMetadata?.totalTokenCount || pTok + cTok);
      void appendAiUsageRecord({
        category: 'llm',
        feature: 'wechat_article_generate',
        provider,
        model,
        promptTokens: pTok,
        completionTokens: cTok,
        totalTokens: tTok,
        audioDurationSec: 0,
        latencyMs: Date.now() - t0,
        status: 'success',
        pointsSpent: 0,
        projectName: params.state.projectTitle || '未命名播客',
      });
      return String(data.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
    }

    if (provider === 'anthropic') {
      const anthBase = (routedLlm.baseUrl?.trim() || 'https://api.anthropic.com/v1').replace(
        /\/+$/,
        ''
      );
      const resp = await fetch(`${anthBase}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          temperature: params.temperature,
          system: params.systemPrompt,
          messages: [{ role: 'user', content: params.userPrompt }],
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
        error?: { message?: string };
      };
      if (!resp.ok) {
        void appendAiUsageRecord({
          category: 'llm',
          feature: 'wechat_article_generate',
          provider,
          model,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          audioDurationSec: 0,
          latencyMs: Date.now() - t0,
          status: 'error',
          errorMessage: data.error?.message || `HTTP ${resp.status}`,
          pointsSpent: 0,
          projectName: params.state.projectTitle || '未命名播客',
        });
        throw new Error(data.error?.message || `Claude 自定义网关请求失败 (HTTP ${resp.status})`);
      }
      const pTok = Number(data.usage?.input_tokens || 0);
      const cTok = Number(data.usage?.output_tokens || 0);
      void appendAiUsageRecord({
        category: 'llm',
        feature: 'wechat_article_generate',
        provider,
        model,
        promptTokens: pTok,
        completionTokens: cTok,
        totalTokens: pTok + cTok,
        audioDurationSec: 0,
        latencyMs: Date.now() - t0,
        status: 'success',
        pointsSpent: 0,
        projectName: params.state.projectTitle || '未命名播客',
      });
      return (data.content || [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text || '')
        .join('') || '{}';
    }

    const openaiBase = (
      routedLlm.baseUrl?.trim() ||
      (provider === 'deepseek' ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1')
    ).replace(/\/+$/, '');
    const resp = await fetch(`${openaiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: params.temperature,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      error?: { message?: string };
    };
    if (!resp.ok) {
      void appendAiUsageRecord({
        category: 'llm',
        feature: 'wechat_article_generate',
        provider,
        model,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        audioDurationSec: 0,
        latencyMs: Date.now() - t0,
        status: 'error',
        errorMessage: data.error?.message || `HTTP ${resp.status}`,
        pointsSpent: 0,
        projectName: params.state.projectTitle || '未命名播客',
      });
      throw new Error(data.error?.message || `自定义网关请求失败 (HTTP ${resp.status})`);
    }
    const pTok = Number(data.usage?.prompt_tokens || 0);
    const cTok = Number(data.usage?.completion_tokens || 0);
    const tTok = Number(data.usage?.total_tokens || pTok + cTok);
    void appendAiUsageRecord({
      category: 'llm',
      feature: 'wechat_article_generate',
      provider,
      model,
      promptTokens: pTok,
      completionTokens: cTok,
      totalTokens: tTok,
      audioDurationSec: 0,
      latencyMs: Date.now() - t0,
      status: 'success',
      pointsSpent: 0,
      projectName: params.state.projectTitle || '未命名播客',
    });
    return String(data.choices?.[0]?.message?.content || '{}');
  }

  const resp = await fetch(`${baseUrl}/api/ai/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify({
      provider,
      model,
      apiKey,
      feature: 'wechat_article_generate',
      projectName: params.state.projectTitle || '未命名播客',
      systemPrompt: params.systemPrompt,
      prompt: params.userPrompt,
      temperature: params.temperature,
      responseFormat: 'json_object',
    }),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    content?: string;
    error?: string;
    usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
    cost?: { balancePoints?: number; pointsSpent?: number };
  };
  if (!resp.ok) {
    void appendAiUsageRecord({
      category: 'llm',
      feature: 'wechat_article_generate',
      provider,
      model,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      audioDurationSec: 0,
      latencyMs: Date.now() - t0,
      status: 'error',
      errorMessage: data.error || `HTTP ${resp.status}`,
      pointsSpent: 0,
      projectName: params.state.projectTitle || '未命名播客',
    });
    throw new Error(data.error || `公众号 AI 生成请求失败 (HTTP ${resp.status})`);
  }
  const pTok = Number(data.usage?.inputTokens || 0);
  const cTok = Number(data.usage?.outputTokens || 0);
  const tTok = Number(data.usage?.totalTokens || pTok + cTok);
  void appendAiUsageRecord({
    category: 'llm',
    feature: 'wechat_article_generate',
    provider,
    model,
    promptTokens: pTok,
    completionTokens: cTok,
    totalTokens: tTok,
    audioDurationSec: 0,
    latencyMs: Date.now() - t0,
    status: 'success',
    projectName: params.state.projectTitle || '未命名播客',
    ...(typeof data.cost?.pointsSpent === 'number' ? { pointsSpent: data.cost.pointsSpent } : {}),
  });
  notifyWalletBalanceChanged(
    typeof data.cost?.balancePoints === 'number' ? data.cost.balancePoints : undefined
  );
  return String(data.content || '{}');
}

export async function generateWeChatArticleOutline(params: {
  state: PodcastProjectState;
  transcript: string;
  title?: string;
  podcastName: string;
  authorName: string;
  guestInfo?: string;
  styleId: WeChatArticleStyleId;
}): Promise<WeChatOutlineResult> {
  const styleCfg =
    WECHAT_ARTICLE_STYLES.find((s) => s.id === params.styleId) || WECHAT_ARTICLE_STYLES[0];

  const systemPrompt = `你是一位${styleCfg.outlineRole}，正在为播客《${params.podcastName}》（主理人：${params.authorName}）策划一篇微信公众号长文大纲。

【核心内容隔离铁律】：
- 必须 100% 依据本次提供的【文稿实录】提炼大纲与选题，严禁脑补未出现的数字、案例或话题。

【当前选定风格】：${styleCfg.name}
${styleCfg.outlineRules}

【输出格式强制要求】：
必须严格且仅输出 JSON 对象：
{
  "selected_title": "${styleCfg.titleHint}",
  "alternative_titles": ["备选标题1", "备选标题2", "备选标题3"],
  "digest": "${styleCfg.digestHint}",
  "golden_quotes": [
    { "speaker": "发言人", "quote": "摘自本次文字稿的金句原话", "note": "所在模块" }
  ],
  "sections": [
    {
      "section_number": "01",
      "heading": "二级小标题",
      "key_points": ["核心观点1", "逻辑展开2"],
      "has_table": false,
      "table_idea": "",
      "case_or_dialogue": "引用原声案例",
      "goal": "本节核心认知"
    }
  ],
  "outline_markdown": "完整的 Markdown 格式大纲草稿"
}`;

  const userPrompt = `【播客信息】：
- 节目：《${params.podcastName}》
- 主理人：${params.authorName}
${params.guestInfo?.trim() ? `- 特邀嘉宾：${params.guestInfo.trim()}\n` : ''}${params.title?.trim() ? `- 参考标题：${params.title.trim()}\n` : ''}
【文稿实录（节选/全文）】：
${params.transcript.slice(0, 15000)}`;

  const raw = await callCloudWeChatLlm({
    state: params.state,
    systemPrompt,
    userPrompt,
    temperature: styleCfg.temperature,
  });
  const parsed = safeParseWeChatJson<WeChatOutlineResult>(raw);
  if (!parsed) {
    throw new Error('大纲解析失败，模型返回了非合法 JSON');
  }
  const outlineMd =
    parsed.outline_markdown ||
    (Array.isArray(parsed.sections)
      ? parsed.sections
          .map(
            (s) =>
              `## ${s.section_number || ''} ${s.heading}\n${(s.key_points || []).map((k) => `- ${k}`).join('\n')}`
          )
          .join('\n\n')
      : '');
  return {
    selected_title: parsed.selected_title || params.title || `${params.podcastName} · 深度精编`,
    alternative_titles: Array.isArray(parsed.alternative_titles) ? parsed.alternative_titles : [],
    digest: parsed.digest || '',
    golden_quotes: Array.isArray(parsed.golden_quotes) ? parsed.golden_quotes : [],
    sections: Array.isArray(parsed.sections) ? parsed.sections : [],
    outline_markdown: outlineMd,
  };
}

export async function generateWeChatArticleBody(params: {
  state: PodcastProjectState;
  transcript: string;
  outline?: string;
  title?: string;
  podcastName: string;
  authorName: string;
  guestInfo?: string;
  ctaText?: string;
  styleId: WeChatArticleStyleId;
}): Promise<WeChatArticleResult> {
  const styleCfg =
    WECHAT_ARTICLE_STYLES.find((s) => s.id === params.styleId) || WECHAT_ARTICLE_STYLES[0];

  const systemPrompt = `你是一位${styleCfg.articleRole}。
你的任务是将播客《${params.podcastName}》（主理人：${params.authorName}）的本次文字稿，改写为一篇约 1800~2200 字、极具阅读穿透力的微信公众号长文。

【核心内容隔离铁律】：
- 本文所有论点、案例、数字、金句必须 100% 源自本次提供的【待改写播客文字稿】，严禁虚构外部案例或数字。

【当前选定风格】：${styleCfg.name}
${styleCfg.articleRules}

【通用排版规范】：
1. 原声金句使用 \`> 引用块\`（直接引用金句原话，不加发言人前缀）。
2. 若涉及多方案对比、规则或适用人群差异，输出标准 Markdown 表格（\`| 列1 | 列2 |\`）。
3. 设立 3~4 个富有张力的二级小标题（\`## 标题\`），适度使用 \`**加粗**\` 与 \`==金句高亮==\`。

【输出格式强制要求】：
必须严格且仅输出 JSON 对象：
{
  "title": "${styleCfg.titleHint}",
  "alternative_titles": ["备选标题1", "备选标题2", "备选标题3", "备选标题4"],
  "digest": "${styleCfg.digestHint}",
  "golden_quotes": [{ "speaker": "发言人", "quote": "金句原声", "context": "议题" }],
  "article_markdown": "完整的公众号长文 Markdown 正文（包含 ## 小标题、> 引用块、**加粗**、==高亮== 等）",
  "cta_text": "文末针对节目收听或听友交流的引导语（1~2 句话）"
}`;

  const userPrompt = `【节目基本信息】：
- 节目：《${params.podcastName}》
- 主理人：${params.authorName}
${params.guestInfo?.trim() ? `- 特邀嘉宾：${params.guestInfo.trim()}\n` : ''}${params.title?.trim() ? `- 参考主题/主标题：${params.title.trim()}\n` : ''}${params.ctaText?.trim() ? `- 指定文末引导语参考：${params.ctaText.trim()}\n` : ''}
${params.outline?.trim() ? `【已确认文章大纲】：\n${params.outline.trim()}\n\n` : ''}【待改写播客文字稿】：
${params.transcript.slice(0, 15000)}`;

  const raw = await callCloudWeChatLlm({
    state: params.state,
    systemPrompt,
    userPrompt,
    temperature: styleCfg.temperature,
  });
  const parsed = safeParseWeChatJson<WeChatArticleResult>(raw);
  if (!parsed || !parsed.article_markdown) {
    throw new Error('长文解析失败，模型未能生成有效的 article_markdown');
  }
  return {
    title: parsed.title || params.title || `${params.podcastName} · 深度专栏`,
    alternative_titles: Array.isArray(parsed.alternative_titles) ? parsed.alternative_titles : [],
    digest: parsed.digest || '',
    golden_quotes: Array.isArray(parsed.golden_quotes) ? parsed.golden_quotes : [],
    article_markdown: parsed.article_markdown,
    cta_text: parsed.cta_text || params.ctaText || '',
  };
}

export async function iterateWeChatArticle(params: {
  state: PodcastProjectState;
  currentArticle: WeChatArticleResult;
  feedback: string;
  transcript: string;
  podcastName: string;
  authorName: string;
  styleId: WeChatArticleStyleId;
}): Promise<WeChatArticleResult> {
  if (!params.feedback.trim()) {
    throw new Error('请填写具体的修改意见');
  }
  const styleCfg =
    WECHAT_ARTICLE_STYLES.find((s) => s.id === params.styleId) || WECHAT_ARTICLE_STYLES[0];

  const systemPrompt = `你是微信公众号首席主编，正在根据主理人反馈对当前长文做针对性打磨迭代。
保持【${styleCfg.name}】核心文风与手机短段落呼吸感排版，严格忠实于原始文字稿事实，不编造新案例。

必须严格且仅输出 JSON 对象：
{
  "title": "修改后的主标题（若无需改标题则保持原样）",
  "alternative_titles": ["备选标题1", "备选标题2", "备选标题3"],
  "digest": "修改后的导读",
  "golden_quotes": [{ "speaker": "发言人", "quote": "金句", "context": "议题" }],
  "article_markdown": "修改后的完整 Markdown 正文",
  "cta_text": "文末引导语",
  "changelog": "1句话简述本次具体优化了哪些地方"
}`;

  const userPrompt = `【主理人修改意见】：${params.feedback.trim()}

【当前文章标题】：${params.currentArticle.title}
【当前文章导读】：${params.currentArticle.digest}
【当前文章 Markdown】：
${params.currentArticle.article_markdown.slice(0, 12000)}

【原始文字稿参考（节选）】：
${params.transcript.slice(0, 6000)}`;

  const raw = await callCloudWeChatLlm({
    state: params.state,
    systemPrompt,
    userPrompt,
    temperature: styleCfg.temperature,
  });
  const parsed = safeParseWeChatJson<WeChatArticleResult>(raw);
  if (!parsed || !parsed.article_markdown) {
    throw new Error('二次迭代解析失败，请重试');
  }
  return {
    title: parsed.title || params.currentArticle.title,
    alternative_titles:
      Array.isArray(parsed.alternative_titles) && parsed.alternative_titles.length > 0
        ? parsed.alternative_titles
        : params.currentArticle.alternative_titles,
    digest: parsed.digest || params.currentArticle.digest,
    golden_quotes:
      Array.isArray(parsed.golden_quotes) && parsed.golden_quotes.length > 0
        ? parsed.golden_quotes
        : params.currentArticle.golden_quotes,
    article_markdown: parsed.article_markdown,
    cta_text: parsed.cta_text || params.currentArticle.cta_text,
    changelog: parsed.changelog || '已完成针对性优化',
  };
}
