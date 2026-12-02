import { PodcastShownotes } from '../types/podcast';
import {
  PublishEpisodeMeta,
  PublishHistoryRecord,
  WavPubConfig,
} from '../types/planningAndPublish';
import {
  formatOptionalModulesMarkdown,
  formatShownotesMarkdown,
  formatShownotesTimelineRow,
} from './shownotesGenerator';
import {
  runPythonSidecarWavPubPublish,
  runPythonSidecarWavPubTest,
} from './tauriBridge';
import {
  replaceInlineDataImagesInText,
  uploadDataUrlToCloud,
} from './cloudSyncClient';

const WAVPUB_CONFIG_KEY = 'podcraft.wavpub.config.v1';
const WAVPUB_HISTORY_KEY = 'podcraft.wavpub.history.v1';

export function extractWavPubPodcastId(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  const urlMatch = trimmed.match(/\/creator\/([0-9a-f-]{8,})(?:\/|$|\?)/i);
  if (urlMatch) return urlMatch[1];
  return trimmed;
}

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
    testEndpointPath: '/api/creator/podcasts/{podcastId}/hosted/context',
    publishEndpointPath: '/api/creator/podcasts/{podcastId}/hosted/episodes',
    defaultContentFormat: 'html',
  };
}

export function loadWavPubConfig(): WavPubConfig {
  const def = createDefaultWavPubConfig();
  try {
    const raw = window.localStorage.getItem(WAVPUB_CONFIG_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw) as Partial<WavPubConfig>;
    const rawTestPath = (parsed.testEndpointPath || '').trim();
    const rawPubPath = (parsed.publishEndpointPath || '').trim();
    const migratedTestPath =
      !rawTestPath || rawTestPath === '/api/v1/podcasts'
        ? def.testEndpointPath
        : rawTestPath;
    const migratedPubPath =
      !rawPubPath || rawPubPath === '/api/v1/episodes'
        ? def.publishEndpointPath
        : rawPubPath;
    return {
      ...def,
      ...parsed,
      podcastId: extractWavPubPodcastId(parsed.podcastId || ''),
      testEndpointPath: migratedTestPath,
      publishEndpointPath: migratedPubPath,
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

function renderInlineMarkdownHtml(raw: string): string {
  let html = escapeHtml(raw);
  // ![alt](url)
  html = html.replace(
    /!\[([^\]]*)\]\(([^)]+)\)/g,
    (_, alt, url) => `<img src="${url}" alt="${alt || '配图'}" />`
  );
  // [text](url)
  html = html.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_, text, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`
  );
  // **bold**
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // *italic*
  html = html.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  // `code`
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  return html;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

/**
 * 将 HTML 转换为浏览器渲染后的纯文本排版（去除 HTML 标签，保留分段、标题与列表结构），
 * 适用于不解析 HTML 标签、直接展示纯文本单集说明的平台（如 wav.pub）。
 */
export function htmlToRenderedPlainText(html: string): string {
  if (!html) return '';
  let text = html;
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<hr\s*\/?>/gi, '\n──────────\n');
  text = text.replace(
    /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*\balt=["']([^"']*)["'][^>]*\/?>/gi,
    (_, src, alt) => `\n${alt ? `[${alt}] ` : ''}${src}\n`
  );
  text = text.replace(
    /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*\/?>/gi,
    (_, src) => `\n${src}\n`
  );
  text = text.replace(
    /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_, href, label) => {
      const cleanLabel = label.replace(/<[^>]+>/g, '').trim();
      if (!cleanLabel || cleanLabel === href) return href;
      return `${cleanLabel} (${href})`;
    }
  );
  text = text.replace(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi, '\n\n$1\n');
  text = text.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '• $1\n');
  text = text.replace(/<\/(p|div|ul|ol|blockquote)>/gi, '\n\n');
  text = text.replace(/<[^>]+>/g, '');
  text = decodeHtmlEntities(text);
  text = text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text;
}

export function renderMarkdownBlockToHtml(md: string): string {
  const trimmed = (md || '').trim();
  if (!trimmed) return '';
  const rawLines = trimmed.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i].trimEnd();
    const s = line.trim();
    if (!s) {
      i++;
      continue;
    }

    // 分割线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(s)) {
      out.push('<hr />');
      i++;
      continue;
    }

    // 标题 # / ## / ### / ####
    const hMatch = s.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const tag = level <= 2 ? 'h3' : 'h4';
      out.push(`<${tag}>${renderInlineMarkdownHtml(hMatch[2].trim())}</${tag}>`);
      i++;
      continue;
    }

    // 无序列表
    if (/^[-*+]\s+/.test(s)) {
      const items: string[] = [];
      while (i < rawLines.length && /^[-*+]\s+/.test(rawLines[i].trim())) {
        items.push(`<li>${renderInlineMarkdownHtml(rawLines[i].trim().replace(/^[-*+]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(s)) {
      const items: string[] = [];
      while (i < rawLines.length && /^\d+\.\s+/.test(rawLines[i].trim())) {
        items.push(`<li>${renderInlineMarkdownHtml(rawLines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // 引用块
    if (/^>\s?/.test(s)) {
      const qLines: string[] = [];
      while (i < rawLines.length && /^>\s?/.test(rawLines[i].trim())) {
        qLines.push(renderInlineMarkdownHtml(rawLines[i].trim().replace(/^>\s?/, '')));
        i++;
      }
      out.push(`<blockquote><p>${qLines.join('<br/>')}</p></blockquote>`);
      continue;
    }

    // 普通段落（直到空行或块级语法开始）
    const pLines: string[] = [];
    while (i < rawLines.length) {
      const cur = rawLines[i].trimEnd();
      const cs = cur.trim();
      if (
        !cs ||
        /^(#{1,4})\s+/.test(cs) ||
        /^[-*+]\s+/.test(cs) ||
        /^\d+\.\s+/.test(cs) ||
        /^>\s?/.test(cs) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cs)
      ) {
        break;
      }
      pLines.push(renderInlineMarkdownHtml(cur));
      i++;
    }
    if (pLines.length > 0) {
      out.push(`<p>${pLines.join('<br/>')}</p>`);
    }
  }
  return out.join('\n');
}

export function formatShownotesHtml(shownotes: PodcastShownotes): string {
  if (typeof shownotes.customMarkdown === 'string') {
    return renderMarkdownBlockToHtml(shownotes.customMarkdown);
  }
  const parts: string[] = [];
  if (shownotes.summary.trim() || (shownotes.summaryImages && shownotes.summaryImages.length > 0)) {
    const paragraphs = shownotes.summary
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
      .join('');
    const imgs = (shownotes.summaryImages || [])
      .filter((img) => img.url?.trim())
      .map(
        (img) =>
          `<p><img src="${escapeHtml(img.url.trim())}" alt="${escapeHtml(
            img.caption?.trim() || '节目配图'
          )}" /></p>`
      )
      .join('');
    parts.push(`${paragraphs}${imgs}`);
  }

  if (shownotes.guests.length > 0) {
    const guestBlocks = shownotes.guests
      .map((g) => {
        const trimmedContact = g.contact?.trim() || '';
        const wechat = trimmedContact
          ? /^微信[:：]/.test(trimmedContact)
            ? trimmedContact
            : `微信：${trimmedContact}`
          : '';
        const wechatKey = wechat.replace(/^微信[:：]/, '').trim();
        const badgeParts: string[] = [];
        if (wechat) {
          badgeParts.push(`【${escapeHtml(wechat)}】`);
        }

        const list = (g.socialAccounts || []).filter(
          (s) => s.platform.trim() || s.handle.trim() || (s.url && s.url.trim())
        );
        const sortedSocials = [...list].sort((a, b) => {
          const aIsWx = /^微信$/i.test(a.platform.trim()) ? 0 : 1;
          const bIsWx = /^微信$/i.test(b.platform.trim()) ? 0 : 1;
          return aIsWx - bIsWx;
        });
        for (const s of sortedSocials) {
          const platform = s.platform.trim();
          const handle = s.handle.trim();
          const url = s.url?.trim() || '';
          if (/^微信$/i.test(platform) && wechatKey && handle === wechatKey) {
            continue;
          }
          const valueText = handle || url;
          if (!valueText && !platform) continue;
          const valueHtml = url
            ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(
                handle || url
              )}</a>`
            : escapeHtml(valueText);
          badgeParts.push(
            platform ? `【${escapeHtml(platform)}：${valueHtml}】` : `【${valueHtml}】`
          );
        }
        if (sortedSocials.length === 0 && g.socialAccount?.trim()) {
          badgeParts.push(`【${escapeHtml(g.socialAccount.trim())}】`);
        }

        const roleCompany = [g.roleTitle?.trim(), g.company?.trim()].filter(Boolean).join('@');
        const tagsLine = (g.tags ?? []).map((t) => t.trim()).filter(Boolean).join(' / ');
        const bioText = (g.bio ?? '').trim();
        const posterHtml = g.customAvatarUrl?.trim()
          ? `<br/><img src="${escapeHtml(g.customAvatarUrl.trim())}" alt="${escapeHtml(g.name)} 海报" />`
          : '';
        return `<p><strong>${escapeHtml(g.name)}</strong>${badgeParts.join('')}${
          roleCompany ? `<br/>${escapeHtml(roleCompany)}` : ''
        }${tagsLine ? `<br/>${escapeHtml(tagsLine)}` : ''}${
          bioText ? `<br/>${escapeHtml(bioText)}` : ''
        }${posterHtml}</p>`;
      })
      .join('');
    parts.push(`<h3>嘉宾与主播</h3>${guestBlocks}`);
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
      .map((r) => {
        const imgTag = r.imageUrl?.trim()
          ? `<br/><img src="${escapeHtml(r.imageUrl.trim())}" alt="${escapeHtml(r.title || '参考配图')}" />`
          : '';
        return `<li><strong>${escapeHtml(r.title)}</strong>${r.note ? ` — ${escapeHtml(r.note)}` : ''}${imgTag}</li>`;
      })
      .join('');
    parts.push(`<h3>提及书目与资料</h3><ul>${refs}</ul>`);
  }

  const optionalText = formatOptionalModulesMarkdown(shownotes);
  if (optionalText) {
    parts.push(renderMarkdownBlockToHtml(optionalText));
  }

  return parts.join('\n');
}

export function buildWavPubPublishPayload(
  shownotes: PodcastShownotes,
  meta: PublishEpisodeMeta,
  config: WavPubConfig
): Record<string, unknown> {
  const format = meta.contentFormat || config.defaultContentFormat || 'html';
  const markdownContent = formatShownotesMarkdown(shownotes);
  const htmlContent = formatShownotesHtml(shownotes);
  const renderedContent = format === 'html' ? htmlContent : markdownContent;
  const descriptionText =
    format === 'html' ? htmlToRenderedPlainText(htmlContent) : markdownContent;

  const hasOverHour = shownotes.timeline.some((t) => t.timeSec >= 3600);
  const chapters = [...shownotes.timeline]
    .sort((a, b) => a.timeSec - b.timeSec)
    .map((t) => ({
      timeSec: t.timeSec,
      timecode: formatShownotesTimelineRow(t, !hasOverHour).split(' ')[0],
      title: t.title,
      summary: t.summary || '',
    }));

  let normalizedScheduledAt: string | undefined;
  if (meta.publishMode === 'schedule' && meta.scheduledAt?.trim()) {
    const parsedDate = new Date(meta.scheduledAt.trim());
    normalizedScheduledAt = Number.isNaN(parsedDate.getTime())
      ? meta.scheduledAt.trim()
      : parsedDate.toISOString();
  }

  return {
    podcastId: extractWavPubPodcastId(config.podcastId) || undefined,
    rssUrl: config.rssUrl.trim() || undefined,
    title: shownotes.episodeTitle.trim() || '未命名播客单集',
    summary: shownotes.summary.trim(),
    description: descriptionText,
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
    scheduledAt: normalizedScheduledAt,
    audioFilePath: meta.audioFilePath?.trim() || undefined,
    coverImageDataUrl: meta.coverImageDataUrl || undefined,
  };
}

export async function testWavPubConnection(config: WavPubConfig) {
  return runPythonSidecarWavPubTest(config);
}

async function sanitizeShownotesImagesForPublish(
  shownotes: PodcastShownotes
): Promise<PodcastShownotes> {
  const nextSummary = await replaceInlineDataImagesInText(shownotes.summary);
  const nextClosingNote = shownotes.closingNote
    ? await replaceInlineDataImagesInText(shownotes.closingNote)
    : shownotes.closingNote;
  const nextCustomMarkdown =
    typeof shownotes.customMarkdown === 'string'
      ? await replaceInlineDataImagesInText(shownotes.customMarkdown)
      : shownotes.customMarkdown;

  const nextSummaryImages = shownotes.summaryImages
    ? await Promise.all(
        shownotes.summaryImages.map(async (img) => ({
          ...img,
          url: img.url ? await uploadDataUrlToCloud(img.url) : img.url,
        }))
      )
    : shownotes.summaryImages;

  const nextGuests = await Promise.all(
    shownotes.guests.map(async (g) => ({
      ...g,
      customAvatarUrl: g.customAvatarUrl
        ? await uploadDataUrlToCloud(g.customAvatarUrl)
        : g.customAvatarUrl,
    }))
  );

  const nextReferences = shownotes.references
    ? await Promise.all(
        shownotes.references.map(async (r) => ({
          ...r,
          imageUrl: r.imageUrl ? await uploadDataUrlToCloud(r.imageUrl) : r.imageUrl,
        }))
      )
    : shownotes.references;

  const nextOptionalModules = shownotes.optionalModules
    ? await Promise.all(
        shownotes.optionalModules.map(async (m) => ({
          ...m,
          content: await replaceInlineDataImagesInText(m.content),
        }))
      )
    : shownotes.optionalModules;

  return {
    ...shownotes,
    summary: nextSummary,
    closingNote: nextClosingNote,
    customMarkdown: nextCustomMarkdown,
    summaryImages: nextSummaryImages,
    guests: nextGuests,
    references: nextReferences,
    optionalModules: nextOptionalModules,
  };
}

export async function publishEpisodeToWavPub(
  config: WavPubConfig,
  shownotes: PodcastShownotes,
  meta: PublishEpisodeMeta
): Promise<{
  ok: boolean;
  record: PublishHistoryRecord;
}> {
  const pid = extractWavPubPodcastId(config.podcastId);
  const rawPath = (
    config.publishEndpointPath ||
    (pid ? `/api/creator/podcasts/${pid}/hosted/episodes` : '/api/v1/episodes')
  ).trim();
  const path = pid ? rawPath.replace(/\{podcastId\}/g, pid) : rawPath;
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;

  let sanitizedShownotes = shownotes;
  try {
    sanitizedShownotes = await sanitizeShownotesImagesForPublish(shownotes);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Base64 图片转存云端失败';
    const record: PublishHistoryRecord = {
      id: `pub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      publishedAt: new Date().toISOString(),
      title: String(shownotes.episodeTitle.trim() || '未命名单集'),
      mode: meta.publishMode,
      status: 'failed',
      endpoint,
      message: `Shownotes 中包含本地 Base64 图片且自动上传图床失败（直接提交会超出 4000 字限制）：${errMsg}`,
    };
    appendPublishHistory(record);
    return { ok: false, record };
  }

  const payload = buildWavPubPublishPayload(sanitizedShownotes, meta, config);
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
