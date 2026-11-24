import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PACKAGE_SUMMARY,
  formatCommitEntry,
  mergeReleaseIntoChangelog,
  shouldSkipCommitMessage,
  upsertUnreleasedEntry,
} from '../../scripts/append-changelog.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const HOOKS_DIR = path.join(PROJECT_ROOT, '.githooks');
const SCRIPT_SRC = path.join(PROJECT_ROOT, 'scripts/append-changelog.mjs');

describe('append-changelog pure helpers', () => {
  it('formats conventional commits and plain chinese subjects correctly', () => {
    expect(formatCommitEntry('feat: 新增多轨录制')).toBe('- **新增**：新增多轨录制');
    expect(formatCommitEntry('fix(audio): 修复串音问题')).toBe(
      '- **修复 (audio)**：修复串音问题'
    );
    expect(formatCommitEntry('feat!: 升级协议格式')).toBe(
      '- **破坏性变更·新增**：升级协议格式'
    );
    expect(formatCommitEntry('perf(timeline): 优化波形渲染')).toBe(
      '- **性能 (timeline)**：优化波形渲染'
    );
    expect(formatCommitEntry('refactor: 重构状态管理')).toBe(
      '- **重构**：重构状态管理'
    );
    expect(formatCommitEntry('优化打包流程')).toBe('- 优化打包流程');
  });

  it('skips merge, meta changelog, empty, and skip-tagged commits', () => {
    expect(shouldSkipCommitMessage('')).toBe(true);
    expect(shouldSkipCommitMessage('Merge branch "main"')).toBe(true);
    expect(shouldSkipCommitMessage('feat: test [skip changelog]')).toBe(true);
    expect(shouldSkipCommitMessage('fix: test [NO CHANGELOG]')).toBe(true);
    expect(shouldSkipCommitMessage('chore(changelog): update')).toBe(true);
    expect(shouldSkipCommitMessage('docs(changelog): polish')).toBe(true);
    expect(shouldSkipCommitMessage('feat: normal commit')).toBe(false);
  });

  it('inserts, prepends, and deduplicates entries in [Unreleased]', () => {
    const base = `# 版本迭代记录 (Changelog)\n\n---\n\n### [v2.2.2] - 2026-11-24\n- 已有功能\n`;

    const first = upsertUnreleasedEntry(base, '- **新增**：第一条');
    expect(first.changed).toBe(true);
    expect(first.content).toContain(
      '---\n\n### [Unreleased]\n- **新增**：第一条\n\n### [v2.2.2] - 2026-11-24'
    );

    const second = upsertUnreleasedEntry(first.content, '- **修复**：第二条');
    expect(second.changed).toBe(true);
    expect(second.content).toContain(
      '### [Unreleased]\n- **修复**：第二条\n- **新增**：第一条\n\n### [v2.2.2] - 2026-11-24'
    );

    const dup = upsertUnreleasedEntry(second.content, '- **新增**：第一条');
    expect(dup.changed).toBe(false);
  });

  it('merges [Unreleased] into new release and replaces default placeholder', () => {
    const withUnreleased = `# 版本迭代记录 (Changelog)\n\n---\n\n### [Unreleased]\n- **修复**：问题 B\n- **新增**：功能 A\n\n### [v2.2.2] - 2026-11-24\n- 旧版本记录\n`;

    const mergedNew = mergeReleaseIntoChangelog(
      withUnreleased,
      '2.2.3',
      '2026-11-25',
      DEFAULT_PACKAGE_SUMMARY
    );
    expect(mergedNew).not.toContain('### [Unreleased]');
    expect(mergedNew).not.toContain(DEFAULT_PACKAGE_SUMMARY);
    expect(mergedNew).toContain(
      '### [v2.2.3] - 2026-11-25\n- **修复**：问题 B\n- **新增**：功能 A\n\n### [v2.2.2] - 2026-11-24'
    );

    const mergedExisting = mergeReleaseIntoChangelog(
      withUnreleased,
      '2.2.2',
      '2026-11-24',
      '额外发布说明'
    );
    expect(mergedExisting).not.toContain('### [Unreleased]');
    expect(mergedExisting).toContain(
      '### [v2.2.2] - 2026-11-24\n- 额外发布说明\n- **修复**：问题 B\n- **新增**：功能 A\n- 旧版本记录'
    );
  });
});

describe('post-commit hook E2E with real temporary git repository', () => {
  const tempDirs = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function git(cwd, args, env = process.env) {
    return execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  function createTempRepo() {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tapwave-hook-test-'));
    tempDirs.push(repoDir);

    git(repoDir, ['init']);
    git(repoDir, ['config', 'user.name', 'Test User']);
    git(repoDir, ['config', 'user.email', 'test@example.com']);
    git(repoDir, ['config', 'commit.gpgsign', 'false']);
    git(repoDir, ['config', 'core.hooksPath', HOOKS_DIR]);

    fs.mkdirSync(path.join(repoDir, 'scripts'), { recursive: true });
    fs.copyFileSync(
      SCRIPT_SRC,
      path.join(repoDir, 'scripts/append-changelog.mjs')
    );

    fs.writeFileSync(
      path.join(repoDir, 'CHANGELOG.md'),
      '# 版本迭代记录 (Changelog)\n\n---\n\n### [v2.2.2] - 2026-11-24\n- 初始版本\n',
      'utf8'
    );
    git(repoDir, ['add', 'CHANGELOG.md', 'scripts/append-changelog.mjs']);
    git(repoDir, ['commit', '-m', 'chore: init repo [skip changelog]']);

    return repoDir;
  }

  it('appends new commits into [Unreleased] and keeps working tree clean', () => {
    const repo = createTempRepo();

    fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n', 'utf8');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-m', 'feat: 新增测试功能']);

    let changelog = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
    expect(changelog).toContain('### [Unreleased]\n- **新增**：新增测试功能\n');
    expect(git(repo, ['status', '--porcelain']).trim()).toBe('');

    fs.writeFileSync(path.join(repo, 'b.txt'), 'world\n', 'utf8');
    git(repo, ['add', 'b.txt']);
    git(repo, ['commit', '-m', 'fix(audio): 修复串音问题']);

    changelog = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
    expect(changelog).toContain(
      '### [Unreleased]\n- **修复 (audio)**：修复串音问题\n- **新增**：新增测试功能\n'
    );
    expect(git(repo, ['status', '--porcelain']).trim()).toBe('');
  });

  it('preserves unrelated staged files during partial path commit', () => {
    const repo = createTempRepo();

    fs.writeFileSync(path.join(repo, 'staged.txt'), 'keep staged\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'other.txt'), 'commit now\n', 'utf8');
    git(repo, ['add', 'staged.txt', 'other.txt']);

    // 仅提交 other.txt，staged.txt 必须继续留在暂存区
    git(repo, ['commit', '-m', 'perf: 优化加载', '--', 'other.txt']);

    const status = git(repo, ['status', '--porcelain']);
    expect(status).toContain('A  staged.txt');
    expect(status).not.toContain('CHANGELOG.md');
    expect(status).not.toContain('other.txt');

    const headFiles = git(repo, [
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '-r',
      'HEAD',
    ]);
    expect(headFiles).toContain('other.txt');
    expect(headFiles).toContain('CHANGELOG.md');
    expect(headFiles).not.toContain('staged.txt');
  });

  it('skips when CHANGELOG.md is manually modified, dirty, amended, or skipped', () => {
    const repo = createTempRepo();

    // 1. 手动修改 CHANGELOG.md 并提交
    const manualContent =
      '# 版本迭代记录 (Changelog)\n\n---\n\n### [v2.2.2] - 2026-11-24\n- 手动修改条目\n';
    fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), manualContent, 'utf8');
    git(repo, ['add', 'CHANGELOG.md']);
    git(repo, ['commit', '-m', 'docs: 手动更新日志']);
    expect(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8')).toBe(
      manualContent
    );

    // 2. CHANGELOG.md 存在未提交修改时提交其他文件，不覆盖用户草稿
    const dirtyDraft = `${manualContent}\n- 草稿未提交\n`;
    fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), dirtyDraft, 'utf8');
    fs.writeFileSync(path.join(repo, 'c.txt'), 'c\n', 'utf8');
    git(repo, ['add', 'c.txt']);
    git(repo, ['commit', '-m', 'feat: 草稿保护测试']);
    expect(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8')).toBe(
      dirtyDraft
    );

    // 恢复 CHANGELOG.md 干净状态
    fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), manualContent, 'utf8');

    // 3. 普通提交后执行 --amend --no-edit，不重复追加
    fs.writeFileSync(path.join(repo, 'd.txt'), 'd1\n', 'utf8');
    git(repo, ['add', 'd.txt']);
    git(repo, ['commit', '-m', 'feat: 唯一一次']);
    fs.writeFileSync(path.join(repo, 'd.txt'), 'd2\n', 'utf8');
    git(repo, ['add', 'd.txt']);
    git(repo, ['commit', '--amend', '--no-edit']);

    const afterAmend = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
    const occurrences = afterAmend.match(/唯一一次/g) ?? [];
    expect(occurrences.length).toBe(1);

    // 4. [skip changelog] 与 SKIP_CHANGELOG_HOOK=1 均跳过
    fs.writeFileSync(path.join(repo, 'e.txt'), 'e\n', 'utf8');
    git(repo, ['add', 'e.txt']);
    git(repo, ['commit', '-m', 'feat: 被 tag 跳过 [skip changelog]']);

    fs.writeFileSync(path.join(repo, 'f.txt'), 'f\n', 'utf8');
    git(repo, ['add', 'f.txt']);
    git(repo, ['commit', '-m', 'feat: 被环境变量跳过'], {
      ...process.env,
      SKIP_CHANGELOG_HOOK: '1',
    });

    const finalChangelog = fs.readFileSync(
      path.join(repo, 'CHANGELOG.md'),
      'utf8'
    );
    expect(finalChangelog).not.toContain('被 tag 跳过');
    expect(finalChangelog).not.toContain('被环境变量跳过');
  });
});
