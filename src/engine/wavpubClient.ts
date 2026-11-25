import { PodcastShownotes } from '../types/podcast';
import {
  PublishEpisodeMeta,
  PublishHistoryRecord,
  WavPubConfig,
} from '../types/planningAndPublish';
import {
  formatShownotesMarkdown,
  formatShownotesTimelineRow,
} from './shownotesGenerator';
import {
  runPythonSidecarWavPubPublish,
  runPythonSidecarWavPubTest,
} from './tauriBridge';

const WAVPUB_CONFIG_KEY = 'podcraft.wavpub.config.v1';
const WAVPUB_HISTORY_KEY = 'podcraft.wavpub.history.v1';

export function createDefaultWavPubConfig(): WavPubConfig {
  return {
    baseUrl: 'https://wav.pub',
    authMode: 'bearer_api_key',
    apiKey: '',
    cookie: '',
    customHeaderName: 'X-WavPub-Token',
    customHeaderValue: '',
    podcastId: '',
    rssUrl: '',
    testEndpointPath: '/api/v1/podcasts',
    publishEndpointPath: '/api/v1/episodes',
    defaultContentFormat: 'html',
  };
}

export function loadWavPubConfig(): WavPubConfig {
  const def = createDefaultWavPubConfig();
  try {
    const raw = window.localStorage.getItem(WAVPUB_CONFIG_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw) as Partial<WavPubConfig>;
    return {
      ...def,
      ...parsed,
      baseUrl: (parsed.baseUrl || def.baseUrl).trim().replace(/\/+$/, ''),
    };
  } catch {
    return def;
  }
}

export function saveWavPubConfig(config: WavPubConfig): void {
  try {
    const clean: WavPubConfig = {
      ...config,
      baseUrl: (config.baseUrl || 'https://wav.pub').trim().replace(/\/+$/, ''),
    };
    window.localStorage.setItem(WAVPUB_CONFIG_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
}

export function loadPublishHistory(): PublishHistoryRecord[] {
  try {
    const raw = window.localStorage.getItem(WAVPUB_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PublishHistoryRecord[]) : [];
  } catch {
    return [];
  }
}

export function appendPublishHistory(record: PublishHistoryRecord): PublishHistoryRecord[] {
  const current = loadPublishHistory();
  const next = [record, ...current].slice(0, 50);
  try {
    window.localStorage.setItem(WAVPUB_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function clearPublishHistory(): void {
  try {
    window.localStorage.removeItem(WAVPUB_HISTORY_KEY);
  } catch {
    // ignore
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatShownotesHtml(shownotes: PodcastShownotes): string {
  const parts: string[] = [];
  if (shownotes.summary.trim()) {
    const paragraphs = shownotes.summary
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
      .join('');
    parts.push(`<h3>本期简介</h3>${paragraphs}`);
  }

  if (shownotes.guests.length > 0) {
    const guestLis = shownotes.guests
      .map((g) => {
        const meta = [g.roleLabel, g.bio, g.socialAccount].filter(Boolean).join(' · ');
        return `<li><strong>${escapeHtml(g.name)}</strong>${meta ? `：${escapeHtml(meta)}` : ''}</li>`;
      })
      .join('');
    parts.push(`<h3>参与嘉宾与主播</h3><ul>${guestLis}</ul>`);
  }

  if (shownotes.timeline.length > 0) {
    const hasOverHour = shownotes.timeline.some((t) => t.timeSec >= 3600);
    const rows = [...shownotes.timeline]
      .sort((a, b) => a.timeSec - b.timeSec)
      .map((t) => `<li><code>${escapeHtml(formatShownotesTimelineRow(t, !hasOverHour))}</code></li>`)
      .join('');
    parts.push(`<h3>时间轴</h3><ul>${rows}</ul>`);
  }

  if (shownotes.references && shownotes.references.length > 0) {
    const refs = shownotes.references
      .map((r) => `<li><strong>${escapeHtml(r.title)}</strong>${r.note ? ` — ${escapeHtml(r.note)}` : ''}</li>`)
      .join('');
    parts.push(`<h3>提及书目与资料</h3><ul>${refs}</ul>`);
  }

  if (shownotes.benefits.length > 0) {
    const bens = shownotes.benefits
      .map(
        (b) =>
          `<li><strong>${escapeHtml(b.title)}</strong>${b.codeOrLink ? `（${escapeHtml(b.codeOrLink)}）` : ''}${
            b.description ? `：${escapeHtml(b.description)}` : ''
          }</li>`
      )
      .join('');
    parts.push(`<h3>听友福利</h3><ul>${bens}</ul>`);
  }

  return parts.join('\n');
}

export function buildWavPubPublishPayload(
  shownotes: PodcastShownotes,
  meta: PublishEpisodeMeta,
  config: WavPubConfig
): Record<string, unknown> {
  const format = meta.contentFormat || config.defaultContentFormat || 'html';
  const renderedContent =
    format === 'html' ? formatShownotesHtml(shownotes) : formatShownotesMarkdown(shownotes);

  const hasOverHour = shownotes.timeline.some((t) => t.timeSec >= 3600);
  const chapters = [...shownotes.timeline]
    .sort((a, b) => a.timeSec - b.timeSec)
    .map((t) => ({
      timeSec: t.timeSec,
      timecode: formatShownotesTimelineRow(t, !hasOverHour).split(' ')[0],
      title: t.title,
      summary: t.summary || '',
    }));

  return {
    podcastId: config.podcastId.trim() || undefined,
    rssUrl: config.rssUrl.trim() || undefined,
    title: shownotes.episodeTitle.trim() || '未命名播客单集',
    summary: shownotes.summary.trim(),
    shownotes: renderedContent,
    contentFormat: format,
    chapters,
    guests: shownotes.guests.map((g) => ({
      name: g.name,
      role: g.roleLabel,
      bio: g.bio || '',
      social: g.socialAccount || '',
    })),
    tags: meta.tags,
    seasonNumber: meta.seasonNumber.trim() ? Number(meta.seasonNumber) : undefined,
    episodeNumber: meta.episodeNumber.trim() ? Number(meta.episodeNumber) : undefined,
    explicit: meta.explicit,
    publishMode: meta.publishMode,
    status: meta.publishMode === 'draft' ? 'draft' : meta.publishMode === 'schedule' ? 'scheduled' : 'published',
    scheduledAt: meta.publishMode === 'schedule' ? meta.scheduledAt : undefined,
    audioFilePath: meta.audioFilePath?.trim() || undefined,
    coverImageDataUrl: meta.coverImageDataUrl || undefined,
  };
}

export async function testWavPubConnection(config: WavPubConfig) {
  return runPythonSidecarWavPubTest(config);
}

export async function publishEpisodeToWavPub(
  config: WavPubConfig,
  shownotes: PodcastShownotes,
  meta: PublishEpisodeMeta
): Promise<{
  ok: boolean;
  record: PublishHistoryRecord;
}> {
  const payload = buildWavPubPublishPayload(shownotes, meta, config);
  const path = (config.publishEndpointPath || '/api/v1/episodes').trim();
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
  const res = await runPythonSidecarWavPubPublish(config, payload);
  const record: PublishHistoryRecord = {
    id: `pub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    publishedAt: new Date().toISOString(),
    title: String(payload.title || '未命名单集'),
    mode: meta.publishMode,
    status: res.ok ? 'success' : 'failed',
    endpoint: res.url || endpoint,
    statusCode: res.statusCode,
    episodeId: res.episodeId,
    episodeUrl: res.episodeUrl,
    message: res.message || (res.ok ? '发布成功' : '发布失败'),
    rawSnippet: res.rawSnippet,
  };
  appendPublishHistory(record);
  return { ok: Boolean(res.ok), record };
}
