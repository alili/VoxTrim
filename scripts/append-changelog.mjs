#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PACKAGE_SUMMARY = '常规打包发布与性能优化';

const CONVENTIONAL_COMMIT_RE = /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;
const SKIP_TAG_RE = /\[(skip\s+changelog|no\s+changelog)\]/i;
const CHANGELOG_META_COMMIT_RE = /^(chore|docs)\(changelog\):/i;

const TYPE_LABELS = {
  feat: '新增',
  fix: '修复',
  perf: '性能',
  refactor: '重构',
  docs: '文档',
  style: '样式',
  test: '测试',
  build: '构建',
  ci: 'CI',
  chore: '杂项',
  revert: '回滚',
};

const MULTI_STEP_GIT_MARKERS = [
  'MERGE_HEAD',
  'REBASE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
];

/**
 * 判断是否应跳过自动追加到 CHANGELOG。
 */
export function shouldSkipCommitMessage(subject) {
  const trimmed = String(subject ?? '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('Merge ')) return true;
  if (SKIP_TAG_RE.test(trimmed)) return true;
  if (CHANGELOG_META_COMMIT_RE.test(trimmed)) return true;
  return false;
}

/**
 * 将 commit subject 格式化为单行 CHANGELOG 列表项。
 */
export function formatCommitEntry(subject) {
  const trimmed = String(subject ?? '').trim();
  const match = trimmed.match(CONVENTIONAL_COMMIT_RE);
  if (!match) {
    return trimmed.startsWith('- ') ? trimmed : `- ${trimmed}`;
  }

  const [, rawType, scope, breaking, description] = match;
  const typeKey = rawType.toLowerCase();
  const baseLabel = TYPE_LABELS[typeKey] ?? rawType;
  const label = breaking ? `破坏性变更·${baseLabel}` : baseLabel;
  const cleanDesc = description.trim();

  if (scope && scope.trim()) {
    return `- **${label} (${scope.trim()})**：${cleanDesc}`;
  }
  return `- **${label}**：${cleanDesc}`;
}

/**
 * 将一条列表项置顶插入 `### [Unreleased]` 区块并去重。
 */
export function upsertUnreleasedEntry(changelogContent, bulletLine) {
  const normalizedBullet = String(bulletLine ?? '').trim();
  const content = String(changelogContent ?? '');

  if (!content.trim()) {
    return {
      changed: true,
      content: `# 版本迭代记录 (Changelog)\n\n---\n\n### [Unreleased]\n${normalizedBullet}\n`,
    };
  }

  const unreleasedBlockRe = /(### \[Unreleased\]\n)([\s\S]*?)(?=\n### \[|$)/;
  const match = content.match(unreleasedBlockRe);

  if (match) {
    const existingLines = match[2]
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    if (existingLines.includes(normalizedBullet)) {
      return { changed: false, content };
    }

    const mergedLines = [normalizedBullet, ...existingLines];
    const updated = content.replace(
      unreleasedBlockRe,
      `$1${mergedLines.join('\n')}\n`
    );
    return { changed: true, content: updated };
  }

  const newEntry = `### [Unreleased]\n${normalizedBullet}\n`;
  if (/^---[ \t]*\n+/m.test(content)) {
    const updated = content.replace(/^(---)[ \t]*\n+/m, `$1\n\n${newEntry}\n`);
    return { changed: true, content: updated };
  }

  if (/^### \[/m.test(content)) {
    const updated = content.replace(/^(### \[)/m, `${newEntry}\n$1`);
    return { changed: true, content: updated };
  }

  return {
    changed: true,
    content: `${content.trimEnd()}\n\n${newEntry}`,
  };
}

/**
 * 将 `### [Unreleased]` 区块与发版概要合并到目标版本号下（供 package.mjs 调用）。
 */
export function mergeReleaseIntoChangelog(
  changelogContent,
  newVersion,
  today,
  summaryText
) {
  let content = String(changelogContent ?? '').trim()
    ? String(changelogContent)
    : '# 版本迭代记录 (Changelog)\n\n---\n\n';

  let unreleasedLines = [];
  const unreleasedSectionRe = /\n*### \[Unreleased\]\n([\s\S]*?)(?=\n### \[|$)/;
  const unreleasedMatch = content.match(unreleasedSectionRe);

  if (unreleasedMatch) {
    unreleasedLines = unreleasedMatch[1]
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => (line.startsWith('-') ? line : `- ${line}`));

    content = content.replace(unreleasedSectionRe, '\n');
    content = content.replace(/^(---)[ \t]*\n{2,}/m, '$1\n\n');
  }

  const trimmedSummary = String(summaryText ?? '').trim();
  const summaryLines = Array.from(
    new Set(
      trimmedSummary
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => (line.startsWith('-') ? line : `- ${line}`))
    )
  );

  const shouldUseUnreleasedOnly =
    unreleasedLines.length > 0 && trimmedSummary === DEFAULT_PACKAGE_SUMMARY;

  const newLines = (
    shouldUseUnreleasedOnly
      ? unreleasedLines
      : [...summaryLines, ...unreleasedLines]
  ).filter((line, idx, arr) => arr.indexOf(line) === idx);

  const escapedVersion = newVersion.replace(/\./g, '\\.');
  const existingVersionRegex = new RegExp(
    `(### \\[v${escapedVersion}\\] - )\\d{4}-\\d{2}-\\d{2}\\n([\\s\\S]*?)(?=\\n### \\[|$)`
  );

  if (existingVersionRegex.test(content)) {
    content = content.replace(
      existingVersionRegex,
      (_match, prefix, existingBody) => {
        const existingLines = existingBody
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        const mergedLines = [...newLines, ...existingLines].filter(
          (line, idx, arr) => arr.indexOf(line) === idx
        );
        return `${prefix}${today}\n${mergedLines.join('\n')}\n`;
      }
    );
  } else if (/^---[ \t]*\n+/m.test(content)) {
    const newReleaseEntry = `### [v${newVersion}] - ${today}\n${newLines.join('\n')}\n`;
    content = content.replace(/^(---)[ \t]*\n+/m, `$1\n\n${newReleaseEntry}\n`);
  } else {
    const newReleaseEntry = `### [v${newVersion}] - ${today}\n${newLines.join('\n')}\n`;
    content = `${content.trimEnd()}\n\n${newReleaseEntry}`;
  }

  return content;
}

function runGit(args, cwd, env = process.env) {
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function isFileTracked(repoRoot, relativePath) {
  try {
    runGit(['ls-files', '--error-unmatch', '--', relativePath], repoRoot);
    return true;
  } catch {
    return false;
  }
}

/**
 * Git post-commit Hook 主流程：将最新 commit subject 追加到 CHANGELOG.md 并合并进同一笔 commit。
 */
export function runPostCommitHook(repoRootOverride) {
  const skipFlag = String(process.env.SKIP_CHANGELOG_HOOK ?? '').toLowerCase();
  if (skipFlag === '1' || skipFlag === 'true') {
    return { status: 'skipped', reason: 'env' };
  }

  const initialCwd = repoRootOverride || process.cwd();
  const repoRoot = runGit(
    ['rev-parse', '--show-toplevel'],
    initialCwd
  ).trim();
  const rawGitDir = runGit(['rev-parse', '--git-dir'], repoRoot).trim();
  const gitDir = path.isAbsolute(rawGitDir)
    ? rawGitDir
    : path.resolve(repoRoot, rawGitDir);

  for (const marker of MULTI_STEP_GIT_MARKERS) {
    if (fs.existsSync(path.join(gitDir, marker))) {
      return { status: 'skipped', reason: `git-state:${marker}` };
    }
  }

  const parentsLine = runGit(
    ['rev-list', '--parents', '-n', '1', 'HEAD'],
    repoRoot
  ).trim();
  const parents = parentsLine.split(/\s+/).filter(Boolean);
  if (parents.length > 2) {
    return { status: 'skipped', reason: 'merge-commit' };
  }

  const changedFiles = runGit(
    ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', 'HEAD'],
    repoRoot
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (changedFiles.includes('CHANGELOG.md')) {
    return { status: 'skipped', reason: 'already-touched-changelog' };
  }

  const dirtyStatus = runGit(
    ['status', '--porcelain', '--', 'CHANGELOG.md'],
    repoRoot
  ).trim();
  if (dirtyStatus) {
    console.error(
      '[changelog-hook] 检测到 CHANGELOG.md 存在未提交改动，已跳过自动追加。'
    );
    return { status: 'skipped', reason: 'dirty-changelog' };
  }

  const subject = runGit(['log', '-1', '--pretty=%s', 'HEAD'], repoRoot).trim();
  if (shouldSkipCommitMessage(subject)) {
    return { status: 'skipped', reason: 'skip-message' };
  }

  const changelogPath = path.join(repoRoot, 'CHANGELOG.md');
  const existedBefore = fs.existsSync(changelogPath);
  const originalContent = existedBefore
    ? fs.readFileSync(changelogPath, 'utf8')
    : '';

  const bullet = formatCommitEntry(subject);
  const { changed, content: nextContent } = upsertUnreleasedEntry(
    originalContent,
    bullet
  );
  if (!changed) {
    return { status: 'skipped', reason: 'duplicate' };
  }

  fs.writeFileSync(changelogPath, nextContent, 'utf8');

  try {
    if (!isFileTracked(repoRoot, 'CHANGELOG.md')) {
      runGit(['add', '--', 'CHANGELOG.md'], repoRoot);
    }

    runGit(
      ['commit', '--amend', '--no-edit', '--no-verify', '--only', '--', 'CHANGELOG.md'],
      repoRoot,
      { ...process.env, SKIP_CHANGELOG_HOOK: '1' }
    );

    console.log(`[changelog-hook] 已自动追加到 CHANGELOG.md: ${bullet}`);
    return { status: 'updated', bullet };
  } catch (err) {
    try {
      if (existedBefore) {
        fs.writeFileSync(changelogPath, originalContent, 'utf8');
      } else if (fs.existsSync(changelogPath)) {
        fs.unlinkSync(changelogPath);
      }
    } catch {
      // ignore rollback errors
    }

    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `[changelog-hook] 自动合并 CHANGELOG.md 失败，已回滚修改: ${message}`
    );
    return { status: 'failed', reason: message };
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  runPostCommitHook();
}
