import { describe, expect, it } from 'vitest';
import {
  formatSpeechSlidesToEditableText,
  matchSpeechTeleprompterProgress,
  parsePptxBytesToSlides,
  parseSpeechOutlineToSlides,
} from '../engine/speechSlidesParser';
import { LiveUtterance } from '../types/liveSession';

async function deflateRawBytes(raw: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * 构建一个包含 deflate-raw 条目的标准最小 ZIP（用于验证 PPTX 解析器）。
 */
async function buildMinimalZip(entries: Array<{ name: string; content: string }>): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const cdChunks: Uint8Array[] = [];
  let offset = 0;

  for (const item of entries) {
    const nameBytes = enc.encode(item.name);
    const rawBytes = enc.encode(item.content);
    const compBytes = await deflateRawBytes(rawBytes);

    // Local File Header (30 bytes + nameLen)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint16(6, 0, true);
    lfhView.setUint16(8, 8, true); // deflate-raw
    lfhView.setUint32(18, compBytes.length, true);
    lfhView.setUint32(22, rawBytes.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    localChunks.push(lfh, compBytes);

    // Central Directory Header (46 bytes + nameLen)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014b50, true);
    cdhView.setUint16(4, 20, true);
    cdhView.setUint16(6, 20, true);
    cdhView.setUint16(10, 8, true); // deflate-raw
    cdhView.setUint32(20, compBytes.length, true);
    cdhView.setUint32(24, rawBytes.length, true);
    cdhView.setUint16(28, nameBytes.length, true);
    cdhView.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    cdChunks.push(cdh);
    offset += lfh.length + compBytes.length;
  }

  const cdOffset = offset;
  const cdSize = cdChunks.reduce((s, c) => s + c.length, 0);

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, cdOffset, true);

  const totalLen = cdOffset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let ptr = 0;
  for (const c of [...localChunks, ...cdChunks, eocd]) {
    out.set(c, ptr);
    ptr += c.length;
  }
  return out;
}

describe('speechSlidesParser & teleprompter progress', () => {
  it('parses Markdown headings, divider-separated pages, and plain lines into slides', () => {
    const md = [
      '# 第1页：开场与背景',
      '- 为什么要做低延迟架构',
      '- 2026 年的成本目标',
      '备注：先讲一个 30 秒真实故障故事',
      '',
      '# 第2页：核心方案',
      '1. 流式编解码管道',
      '2. 端云协同调度',
    ].join('\n');

    const slides = parseSpeechOutlineToSlides(md);
    expect(slides).toHaveLength(2);
    expect(slides[0].title).toBe('第1页：开场与背景');
    expect(slides[0].bullets).toEqual(['为什么要做低延迟架构', '2026 年的成本目标']);
    expect(slides[0].speakerNotes).toBe('先讲一个 30 秒真实故障故事');
    expect(slides[1].bullets).toEqual(['流式编解码管道', '端云协同调度']);

    const editable = formatSpeechSlidesToEditableText(slides);
    const roundTrip = parseSpeechOutlineToSlides(editable);
    expect(roundTrip).toHaveLength(2);
    expect(roundTrip[0].speakerNotes).toBe('先讲一个 30 秒真实故障故事');

    const dividerSlides = parseSpeechOutlineToSlides(
      '第一页主题\n- 要点甲\n---\n第二页主题\n备注：注意语速'
    );
    expect(dividerSlides).toHaveLength(2);
    expect(dividerSlides[0].bullets).toEqual(['要点甲']);
    expect(dividerSlides[1].speakerNotes).toBe('注意语速');

    const lineSlides = parseSpeechOutlineToSlides('开场白\n架构演进\nQ&A 总结');
    expect(lineSlides).toHaveLength(3);
    expect(lineSlides[1].title).toBe('架构演进');
  });

  it('parses compressed .pptx ZIP binary with slides, notes, and XML entities', async () => {
    const slide1Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:txBody><a:p><a:r><a:t>AI 音频引擎 &amp; 演进</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:txBody>
            <a:p><a:r><a:t>延迟降低 40%</a:t></a:r></a:p>
            <a:p><a:r><a:t>内存占用减少一半</a:t></a:r></a:p>
          </p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:sld>`;

    const slide2Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:txBody><a:p><a:r><a:t>商业化落地案例</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:sld>`;

    const notes1Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:txBody><a:p><a:r><a:t>重点强调 40% 的端到端优化数据</a:t></a:r></a:p><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:notes>`;

    const pptxBytes = await buildMinimalZip([
      { name: 'ppt/slides/slide1.xml', content: slide1Xml },
      { name: 'ppt/slides/slide2.xml', content: slide2Xml },
      { name: 'ppt/notesSlides/notesSlide1.xml', content: notes1Xml },
    ]);

    const slides = await parsePptxBytesToSlides(pptxBytes, 'demo.pptx');
    expect(slides).toHaveLength(2);
    expect(slides[0].title).toBe('AI 音频引擎 & 演进');
    expect(slides[0].bullets).toEqual(['延迟降低 40%', '内存占用减少一半']);
    expect(slides[0].speakerNotes).toBe('重点强调 40% 的端到端优化数据');
    expect(slides[1].title).toBe('商业化落地案例');
  });

  it('tracks covered bullets and advances teleprompter slide when speech moves to next topic', () => {
    const slides = parseSpeechOutlineToSlides(
      [
        '# 第一章：系统架构瓶颈',
        '- 传统方案延迟过高的问题',
        '- 内存峰值难以控制',
        '',
        '# 第二章：全新 Rust 调度引擎',
        '- 零拷贝音频流水线',
      ].join('\n')
    );

    const uttPage1: LiveUtterance[] = [
      {
        id: 'u1',
        speakerId: 'spk_1',
        speakerSource: 'manual',
        startMs: 1000,
        endMs: 4000,
        text: '我们先来看传统方案延迟过高的问题，这是目前最大的瓶颈。',
      },
    ];
    const stay = matchSpeechTeleprompterProgress(slides, uttPage1, '', 0);
    expect(stay.coveredBulletIndices).toContain(0);
    expect(stay.suggestedSlideIdx).toBe(0);

    // 无关闲话不误跳页
    const offTopic = matchSpeechTeleprompterProgress(
      slides,
      uttPage1,
      '大家今天喝咖啡了吗，天气真不错',
      0
    );
    expect(offTopic.suggestedSlideIdx).toBe(0);

    // 讲到下一页核心词时平滑推进到第 2 页
    const advance = matchSpeechTeleprompterProgress(
      slides,
      [
        ...uttPage1,
        {
          id: 'u2',
          speakerId: 'spk_1',
          speakerSource: 'manual',
          startMs: 5000,
          endMs: 9000,
          text: '接下来介绍全新 Rust 调度引擎以及零拷贝音频流水线设计。',
        },
      ],
      '',
      0
    );
    expect(advance.suggestedSlideIdx).toBe(1);
  });
});
