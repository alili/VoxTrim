/**
 * 微信公众号内联 HTML 编译引擎（参考 Smart Sales 公众号排版规范）
 * 严格输出纯内联样式（不含 <style> 标签），全面兼容微信编辑器浅色/深色模式与富文本直接粘贴。
 */

export interface WeChatThemePreset {
  id: 'amber' | 'emerald' | 'blue' | 'ink';
  name: string;
  accentColor: string;
  accentDark: string;
  softBg: string;
  softBorder: string;
  badgeTextColor: string;
}

export const WECHAT_THEME_PRESETS: WeChatThemePreset[] = [
  {
    id: 'amber',
    name: '琥珀暖金',
    accentColor: '#f59e0b',
    accentDark: '#b45309',
    softBg: 'rgba(245, 158, 11, 0.08)',
    softBorder: 'rgba(245, 158, 11, 0.32)',
    badgeTextColor: '#000000',
  },
  {
    id: 'emerald',
    name: '微信翠绿',
    accentColor: '#07c160',
    accentDark: '#047857',
    softBg: 'rgba(7, 193, 96, 0.08)',
    softBorder: 'rgba(7, 193, 96, 0.30)',
    badgeTextColor: '#ffffff',
  },
  {
    id: 'blue',
    name: '专栏深蓝',
    accentColor: '#2563eb',
    accentDark: '#1d4ed8',
    softBg: 'rgba(37, 99, 235, 0.08)',
    softBorder: 'rgba(37, 99, 235, 0.28)',
    badgeTextColor: '#ffffff',
  },
  {
    id: 'ink',
    name: '极简墨黑',
    accentColor: '#18181b',
    accentDark: '#27272a',
    softBg: 'rgba(24, 24, 27, 0.06)',
    softBorder: 'rgba(24, 24, 27, 0.22)',
    badgeTextColor: '#ffffff',
  },
];

export interface WeChatCompileOptions {
  title?: string;
  digest?: string;
  authorName?: string;
  podcastName?: string;
  podcastDesc?: string;
  guestInfo?: string;
  episodeBannerUrl?: string;
  qrcodeUrl?: string;
  ctaText?: string;
  themeId?: WeChatThemePreset['id'];
}

const WECHAT_FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', Arial, sans-serif";

export function escapeHtml(str: string): string {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function parseWeChatInlineStyles(
  text: string,
  theme: WeChatThemePreset = WECHAT_THEME_PRESETS[0]
): string {
  if (!text) return '';
  let res = escapeHtml(text);

  // 发言人加粗前缀: **主播**：
  res = res.replace(
    /\*\*([^*]+)\*\*：/g,
    `<strong style="color: ${theme.accentDark}; font-weight: 800;">$1：</strong>`
  );
  // 常规加粗
  res = res.replace(
    /\*\*([^*]+)\*\*/g,
    '<strong class="wechat-strong" style="color: #111827; font-weight: 700;">$1</strong>'
  );
  // 下划线强调
  res = res.replace(
    /__([^_]+)__/g,
    `<span class="wechat-underline" style="border-bottom: 1.5px solid ${theme.accentColor}; padding-bottom: 1px;">$1</span>`
  );
  // 行内代码/专有名词微标
  res = res.replace(
    /`([^`]+)`/g,
    `<code class="wechat-code" style="background-color: rgba(148, 163, 184, 0.18); padding: 2px 5px; border-radius: 4px; font-size: 13px; font-family: Menlo, Monaco, Consolas, 'Courier New', monospace;">$1</code>`
  );
  // 金句高亮 ==...==
  res = res.replace(
    /==([^=]+)==/g,
    `<span class="wechat-highlight" style="background-color: ${theme.softBg}; padding: 1px 4px; border-radius: 3px; font-weight: 600; border-bottom: 1.5px solid ${theme.accentColor};">$1</span>`
  );

  return res;
}

export function compileMarkdownToWeChatHtml(
  markdownText: string,
  options: WeChatCompileOptions = {}
): string {
  if (!markdownText || !markdownText.trim()) return '';

  const theme =
    WECHAT_THEME_PRESETS.find((t) => t.id === options.themeId) || WECHAT_THEME_PRESETS[0];
  const {
    title = '',
    digest = '',
    authorName = '节目主理人',
    podcastName = '声裁播客专栏',
    podcastDesc = '',
    guestInfo = '',
    episodeBannerUrl = '',
    qrcodeUrl = '',
    ctaText = '',
  } = options;

  const lines = markdownText.split(/\r?\n/);
  const htmlParts: string[] = [];

  const containerStyle = `width: 100%; max-width: 677px; margin: 0 auto; padding: 20px 16px; font-family: ${WECHAT_FONT_FAMILY}; font-size: 15px; color: #262626; line-height: 1.85; letter-spacing: 0.5px; word-break: break-word; box-sizing: border-box;`;

  if (episodeBannerUrl.trim()) {
    htmlParts.push(`
      <section style="margin: 0 0 20px 0; border-radius: 12px; overflow: hidden; border: 1px solid ${theme.softBorder}; box-sizing: border-box; text-align: center; width: 100%;">
        <img src="${escapeHtml(episodeBannerUrl.trim())}" alt="单期节目封面" style="width: 100%; height: auto; display: block; border-radius: 10px; margin: 0 auto;" />
      </section>
    `);
  }

  if (title.trim()) {
    htmlParts.push(`
      <section style="margin-bottom: 24px; text-align: left; width: 100%; font-family: ${WECHAT_FONT_FAMILY};">
        <section class="wechat-heading" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 22px; font-weight: 800; color: #0f172a; line-height: 1.4; margin: 0 0 10px 0; letter-spacing: -0.2px;">${escapeHtml(title.trim())}</section>
        <section style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 12px; color: #64748b; line-height: 1.5; margin-top: 8px;">
          <span class="wechat-heading" style="color: #0f172a; font-weight: bold;">${escapeHtml(authorName.trim() || '节目主理人')}</span>
          <span style="color: #94a3b8; margin: 0 5px;">•</span>
          <span class="wechat-text-muted">《${escapeHtml(podcastName.trim() || '播客专栏')}》</span>
          <span style="color: #94a3b8; margin: 0 5px;">•</span>
          <span style="color: ${theme.accentDark}; font-weight: bold;">深度长文精编</span>
        </section>
      </section>
    `);
  }

  if (digest.trim()) {
    htmlParts.push(`
      <section class="wechat-card-box" style="margin: 20px 0 22px 0; padding: 14px 18px; background-color: ${theme.softBg}; border: 1px solid ${theme.softBorder}; border-left: 4px solid ${theme.accentColor}; border-radius: 6px; font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; color: #334155; line-height: 1.75; box-sizing: border-box; width: 100%;">
        <section style="font-weight: 800; color: ${theme.accentDark}; margin-bottom: 6px; line-height: 1.4; font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px;">
          <span style="display: inline-block; background-color: ${theme.accentColor}; color: ${theme.badgeTextColor}; font-size: 11px; padding: 1px 6px; border-radius: 3px; font-weight: 900; vertical-align: middle; margin-right: 6px;">导读</span>
          <span style="vertical-align: middle;">本期核心速览</span>
        </section>
        <section class="wechat-text-main" style="color: #475569; font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; line-height: 1.75;">${escapeHtml(digest.trim())}</section>
      </section>
    `);
  }

  const trimmedGuest = guestInfo.trim();
  if (trimmedGuest && trimmedGuest !== '无' && trimmedGuest !== '无嘉宾') {
    htmlParts.push(`
      <section class="wechat-guest-box" style="margin: 16px 0 24px 0; padding: 14px 18px; background-color: ${theme.softBg}; border: 1px solid ${theme.softBorder}; border-radius: 8px; font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; line-height: 1.75; box-sizing: border-box; width: 100%;">
        <section style="font-weight: 800; color: ${theme.accentDark}; margin-bottom: 6px; line-height: 1.4; font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px;">
          <span style="margin-right: 6px; vertical-align: middle;">🎙️</span>
          <span style="vertical-align: middle;">本期特邀对谈嘉宾</span>
        </section>
        <section class="wechat-text-main" style="color: #334155; font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; line-height: 1.75; white-space: pre-wrap;">${escapeHtml(trimmedGuest)}</section>
      </section>
    `);
  }

  let inList = false;
  let inQuote = false;
  let quoteBuffer: string[] = [];
  let inTable = false;
  let tableRows: string[] = [];

  const flushQuote = () => {
    if (inQuote && quoteBuffer.length > 0) {
      const qContent = quoteBuffer
        .map((q) => {
          const cleaned = q.replace(
            /^(\*{0,2}[【[(（]?(?:主播|主持人|嘉宾|对谈者|[^\s：:*]{1,8})[)）\]】]?\*{0,2}\s*[：:]\s*)(?=[“"‘'])/,
            ''
          );
          return parseWeChatInlineStyles(cleaned, theme);
        })
        .join('<br/>');
      htmlParts.push(`
        <blockquote class="wechat-quote-box" style="margin: 18px 0; padding: 14px 18px; background-color: ${theme.softBg}; border: 1px solid ${theme.softBorder}; border-left: 4px solid ${theme.accentColor}; border-radius: 4px; color: #1e293b; font-family: ${WECHAT_FONT_FAMILY}; font-size: 15px; line-height: 1.75;">
          ${qContent}
        </blockquote>
      `);
      quoteBuffer = [];
      inQuote = false;
    }
  };

  const flushList = () => {
    if (inList) {
      htmlParts.push('</ul>');
      inList = false;
    }
  };

  const flushTable = () => {
    if (!inTable || tableRows.length === 0) return;

    const separatorRowIndex = tableRows.findIndex((r) =>
      /^\|?(\s*:?-+:?\s*\|?)+$/.test(r.trim())
    );
    const splitCells = (rowStr: string): string[] => {
      const parts = rowStr.split('|').map((c) => c.trim());
      if (parts.length > 0 && parts[0] === '') parts.shift();
      if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
      return parts;
    };

    if (separatorRowIndex === -1 && tableRows.length === 1) {
      htmlParts.push(`
        <p class="wechat-p-paragraph" style="margin: 0 0 16px 0; font-family: ${WECHAT_FONT_FAMILY}; font-size: 15px; color: #27272a; line-height: 1.85; text-align: justify; letter-spacing: 0.3px;">
          ${parseWeChatInlineStyles(tableRows[0], theme)}
        </p>
      `);
      tableRows = [];
      inTable = false;
      return;
    }

    const headerRowIndex = separatorRowIndex !== -1 ? 0 : -1;
    let rawHeaders: string[] = [];
    let alignments: string[] = [];

    if (separatorRowIndex !== -1) {
      rawHeaders = splitCells(tableRows[headerRowIndex] || '');
      const sepCols = splitCells(tableRows[separatorRowIndex]);
      alignments = sepCols.map((col) => {
        if (col.startsWith(':') && col.endsWith(':')) return 'center';
        if (col.endsWith(':')) return 'right';
        return 'left';
      });
    }

    const dataRows: string[][] = [];
    for (let i = 0; i < tableRows.length; i += 1) {
      if (i === headerRowIndex || i === separatorRowIndex) continue;
      const rowCols = splitCells(tableRows[i]);
      if (rowCols.length > 0) dataRows.push(rowCols);
    }

    if (rawHeaders.length === 0 && dataRows.length > 0) {
      rawHeaders = dataRows.shift() || [];
    }

    const maxCols = Math.max(rawHeaders.length, ...dataRows.map((r) => r.length), 1);
    if (rawHeaders.length > 0 || dataRows.length > 0) {
      htmlParts.push(`
        <section data-ignore-width="true" style="margin: 22px 0 24px 0; width: 100%; box-sizing: border-box; overflow-x: auto; -webkit-overflow-scrolling: touch;">
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: collapse; border: 1px solid ${theme.softBorder}; font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; line-height: 1.6; text-align: left; margin: 0; box-sizing: border-box;">
            ${
              rawHeaders.length > 0
                ? `<thead>
                <tr style="background-color: ${theme.softBg}; border-bottom: 2px solid ${theme.accentColor};">
                  ${rawHeaders
                    .map((h, colIdx) => {
                      const align = alignments[colIdx] || 'left';
                      return `<th style="padding: 10px 12px; border: 1px solid ${theme.softBorder}; font-family: ${WECHAT_FONT_FAMILY}; font-weight: 800; color: ${theme.accentDark}; font-size: 14px; text-align: ${align}; white-space: nowrap; background-color: transparent;">${parseWeChatInlineStyles(h, theme)}</th>`;
                    })
                    .join('')}
                </tr>
              </thead>`
                : ''
            }
            <tbody>
              ${dataRows
                .map((row, rIdx) => {
                  const rowBg = rIdx % 2 === 0 ? 'transparent' : theme.softBg;
                  return `<tr style="background-color: ${rowBg}; border-bottom: 1px solid ${theme.softBorder};">
                    ${Array.from({ length: maxCols })
                      .map((_, colIdx) => {
                        const cell = row[colIdx] || '';
                        const align = alignments[colIdx] || 'left';
                        return `<td class="wechat-text-main" style="padding: 9px 12px; border: 1px solid ${theme.softBorder}; color: #334155; font-family: ${WECHAT_FONT_FAMILY}; font-size: 13px; text-align: ${align}; background-color: transparent; vertical-align: middle;">${parseWeChatInlineStyles(cell, theme)}</td>`;
                      })
                      .join('')}
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </section>
      `);
    }

    tableRows = [];
    inTable = false;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flushQuote();
      flushList();
      flushTable();
      continue;
    }

    if (line === '---' || line === '***' || line === '___') {
      flushQuote();
      flushList();
      flushTable();
      htmlParts.push(
        `<hr style="border: 0; border-top: 1px dashed ${theme.softBorder}; margin: 28px 0;" />`
      );
      continue;
    }

    const h1Match = line.match(/^#\s+(.+)$/);
    if (h1Match) {
      flushQuote();
      flushList();
      flushTable();
      htmlParts.push(`
        <section class="wechat-heading" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 20px; font-weight: 800; color: #0f172a; margin: 34px 0 16px 0; line-height: 1.4; letter-spacing: -0.3px; padding-left: 10px; border-left: 4px solid ${theme.accentColor};">
          ${parseWeChatInlineStyles(h1Match[1], theme)}
        </section>
      `);
      continue;
    }

    const h2Match = line.match(/^##\s+(.+)$/);
    if (h2Match) {
      flushQuote();
      flushList();
      flushTable();
      htmlParts.push(`
        <section style="margin: 34px 0 18px 0; font-family: ${WECHAT_FONT_FAMILY};">
          <section style="margin-bottom: 4px;">
            <span style="display: inline-block; background-color: ${theme.accentColor}; color: ${theme.badgeTextColor}; font-weight: 900; font-size: 10px; padding: 2px 6px; border-radius: 3px; vertical-align: middle; margin-right: 8px; font-family: Menlo, Monaco, Consolas, monospace;">INSIGHT</span>
            <span class="wechat-heading" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 18px; font-weight: 800; color: #0f172a; line-height: 1.4; border-bottom: 2px solid ${theme.accentColor}; padding-bottom: 2px; vertical-align: middle; display: inline-block;">
              ${parseWeChatInlineStyles(h2Match[1], theme)}
            </span>
          </section>
        </section>
      `);
      continue;
    }

    const h3Match = line.match(/^###\s+(.+)$/);
    if (h3Match) {
      flushQuote();
      flushList();
      flushTable();
      htmlParts.push(`
        <section class="wechat-heading" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 16px; font-weight: 700; color: #0f172a; margin: 24px 0 10px 0; line-height: 1.4;">
          <span style="display: inline-block; width: 6px; height: 14px; border-radius: 2px; background-color: ${theme.accentColor}; vertical-align: middle; margin-right: 6px;">&nbsp;</span>
          <span style="vertical-align: middle;">${parseWeChatInlineStyles(h3Match[1], theme)}</span>
        </section>
      `);
      continue;
    }

    const h4Match = line.match(/^####\s+(.+)$/);
    if (h4Match) {
      flushQuote();
      flushList();
      flushTable();
      htmlParts.push(`
        <section class="wechat-heading" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; font-weight: 700; color: #1e293b; margin: 18px 0 8px 0; line-height: 1.4;">
          <span style="color: ${theme.accentColor}; font-weight: 900; margin-right: 6px;">▸</span>
          <span style="vertical-align: middle;">${parseWeChatInlineStyles(h4Match[1], theme)}</span>
        </section>
      `);
      continue;
    }

    if (line.startsWith('> ') || line.startsWith('>')) {
      flushList();
      flushTable();
      inQuote = true;
      quoteBuffer.push(line.replace(/^>\s*/, ''));
      continue;
    } else {
      flushQuote();
    }

    const isTableRow =
      (line.startsWith('|') && (line.endsWith('|') || line.split('|').length >= 3)) ||
      (line.includes('|') && line.split('|').length >= 3);
    if (isTableRow) {
      flushQuote();
      flushList();
      inTable = true;
      tableRows.push(line);
      continue;
    } else {
      flushTable();
    }

    if (line.startsWith('- ') || line.startsWith('* ') || line.startsWith('• ')) {
      if (!inList) {
        htmlParts.push(
          `<ul class="wechat-text-main" style="margin: 12px 0 16px 0; padding-left: 20px; list-style-type: disc; color: #334155; font-family: ${WECHAT_FONT_FAMILY}; font-size: 15px;">`
        );
        inList = true;
      }
      htmlParts.push(
        `<li class="wechat-text-main" style="margin-bottom: 8px; font-family: ${WECHAT_FONT_FAMILY}; font-size: 15px; line-height: 1.75; color: #334155;">${parseWeChatInlineStyles(line.slice(2).trim(), theme)}</li>`
      );
      continue;
    } else {
      flushList();
    }

    const numMatch = line.match(/^(\d+)\.\s+(.*)$/);
    if (numMatch) {
      flushQuote();
      flushList();
      htmlParts.push(`
        <table cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 8px 0; padding: 0; border: none; border-collapse: collapse; width: 100%; font-family: ${WECHAT_FONT_FAMILY};">
          <tbody>
            <tr>
              <td width="26" valign="top" style="width: 26px; min-width: 26px; padding: 3px 6px 0 0; border: none; vertical-align: top;">
                <span style="display: block; width: 18px; height: 18px; line-height: 18px; text-align: center; border-radius: 4px; background-color: ${theme.accentColor}; color: ${theme.badgeTextColor}; font-family: ${WECHAT_FONT_FAMILY}; font-size: 11px; font-weight: 900;">${numMatch[1]}</span>
              </td>
              <td class="wechat-text-main" valign="top" style="padding: 0; border: none; vertical-align: top; font-family: ${WECHAT_FONT_FAMILY}; font-size: 15px; line-height: 1.75; color: #334155;">
                ${parseWeChatInlineStyles(numMatch[2].trim(), theme)}
              </td>
            </tr>
          </tbody>
        </table>
      `);
      continue;
    }

    htmlParts.push(`
      <p class="wechat-p-paragraph" style="margin: 0 0 16px 0; font-family: ${WECHAT_FONT_FAMILY}; font-size: 15px; color: #27272a; line-height: 1.85; text-align: justify; letter-spacing: 0.3px;">
        ${parseWeChatInlineStyles(line, theme)}
      </p>
    `);
  }

  flushQuote();
  flushList();
  flushTable();

  if (podcastName.trim() || podcastDesc.trim() || ctaText.trim() || qrcodeUrl.trim()) {
    htmlParts.push(`
      <section class="wechat-hosts-box" style="margin: 28px 0 20px 0; padding: 16px 18px; background-color: ${theme.softBg}; border: 1px solid ${theme.softBorder}; border-radius: 12px; box-sizing: border-box; width: 100%; font-family: ${WECHAT_FONT_FAMILY};">
        <section style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; font-weight: 800; color: ${theme.accentDark}; margin-bottom: 10px; line-height: 1.4;">
          <span style="display: inline-block; background-color: ${theme.accentColor}; color: ${theme.badgeTextColor}; font-size: 11px; padding: 1px 6px; border-radius: 3px; font-weight: 900; vertical-align: middle;">🎙️ 关于节目</span>
        </section>
        ${
          podcastName.trim()
            ? `<section class="wechat-heading" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 14px; font-weight: 800; color: #0f172a; margin-bottom: 4px; line-height: 1.4;">《${escapeHtml(podcastName.trim())}》${authorName.trim() ? ` · ${escapeHtml(authorName.trim())}` : ''}</section>`
            : ''
        }
        ${
          podcastDesc.trim()
            ? `<section class="wechat-text-main" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 13px; color: #475569; line-height: 1.65; margin-bottom: ${ctaText.trim() || qrcodeUrl.trim() ? '10px' : '0'};">${escapeHtml(podcastDesc.trim())}</section>`
            : ''
        }
        ${
          ctaText.trim()
            ? `<section class="wechat-text-main" style="font-family: ${WECHAT_FONT_FAMILY}; font-size: 13px; color: ${theme.accentDark}; font-weight: 600; line-height: 1.6;">${escapeHtml(ctaText.trim())}</section>`
            : ''
        }
        ${
          qrcodeUrl.trim()
            ? `<section style="margin-top: 12px; text-align: center;">
                <img src="${escapeHtml(qrcodeUrl.trim())}" alt="节目收听二维码" style="width: 140px; height: 140px; object-fit: contain; border-radius: 8px; display: inline-block; border: 1px solid ${theme.softBorder}; background: #ffffff; padding: 4px;" />
              </section>`
            : ''
        }
      </section>
    `);
  }

  return `<section class="wechat-article-container" style="${containerStyle}">\n${htmlParts.join('\n')}\n</section>`;
}

export async function copyWeChatRichHtml(html: string): Promise<boolean> {
  if (!html) return false;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof ClipboardItem !== 'undefined'
    ) {
      const htmlBlob = new Blob([html], { type: 'text/html' });
      const textBlob = new Blob([html.replace(/<[^>]+>/g, '')], { type: 'text/plain' });
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': htmlBlob,
          'text/plain': textBlob,
        }),
      ]);
      return true;
    }
  } catch {
    // Fallback to execCommand below
  }

  if (typeof document === 'undefined') return false;
  const container = document.createElement('div');
  container.contentEditable = 'true';
  container.style.position = 'fixed';
  container.style.left = '-99999px';
  container.style.top = '0';
  container.innerHTML = html;
  document.body.appendChild(container);
  try {
    const range = document.createRange();
    range.selectNodeContents(container);
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return document.execCommand('copy');
  } finally {
    document.body.removeChild(container);
  }
}
