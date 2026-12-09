// H1（FIX-ENG-19）：按真实合并树计算 PR 改动列表，拒绝多 merge-base（交叉合并历史）与合并冲突。
// 只把 PR 提交当只读对象做 git merge-base / merge-tree / diff，绝不检出或执行 PR 代码。

import { spawnSync } from 'node:child_process'
import { parseRawDiff } from './plan.mjs'

const SHA_RE = /^[0-9a-f]{40}$/

function gitRun(cwd, args) {
  return spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
}

/**
 * 计算 baseRef 与 headRef 的真实合并树及 diff 文件列表。
 * - 若存在多个 merge-base（交叉合并）或无共同祖先，直接失败关闭；
 * - 若 git merge-tree --write-tree 存在合并冲突，直接失败关闭；
 * - 成功时返回 baseRef..mergedTree 的真实合并改动文件列表。
 */
export function resolvePrMergeDiff({ cwd, baseRef = 'HEAD', headRef }) {
  const problems = []
  if (!cwd || typeof headRef !== 'string' || !headRef.trim()) {
    return { ok: false, files: [], problems: ['缺少仓库路径或 PR 目标提交'] }
  }

  const mb = gitRun(cwd, ['merge-base', '--all', baseRef, headRef])
  if (mb.status !== 0) {
    return { ok: false, files: [], problems: ['无法计算 PR 与基线分支的 merge-base（无共同祖先或提交不存在），拒绝自动放行'] }
  }
  const bases = String(mb.stdout ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (bases.length !== 1) {
    return {
      ok: false,
      files: [],
      problems: [`PR 存在 ${bases.length} 个 merge-base（交叉合并历史），无法安全按单基线判路径，拒绝自动放行`],
    }
  }

  const mt = gitRun(cwd, ['merge-tree', '--write-tree', baseRef, headRef])
  if (mt.status !== 0) {
    return {
      ok: false,
      files: [],
      problems: ['PR 与基线分支存在合并冲突（git merge-tree 失败），无法确认真实合并树，拒绝自动放行'],
    }
  }
  const mergedTree = String(mt.stdout ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((line) => SHA_RE.test(line))
  if (!mergedTree) {
    return { ok: false, files: [], problems: ['git merge-tree 未返回有效的合并树对象摘要'] }
  }

  const diffRes = gitRun(cwd, ['diff', '--raw', '-z', '-M', '--no-ext-diff', '--no-textconv', baseRef, mergedTree])
  if (diffRes.status !== 0) {
    return { ok: false, files: [], problems: ['无法计算基线与真实合并树之间的改动列表'] }
  }
  const files = parseRawDiff(diffRes.stdout ?? '')
  if (!files) {
    return { ok: false, files: [], problems: ['解析真实合并树改动列表失败'] }
  }
  return { ok: true, files, mergedTree, mergeBase: bases[0], problems }
}
