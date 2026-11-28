#!/usr/bin/env node
// 核对 refs/eng/wip/* 保全快照与 refs/codex/turn-diffs/* 快照里的改动，现在的 main 里是否还在。
// 只调用 git 的查询命令；.eng/ 下的状态文件和 render 生成的视图天然会演进，不参与判断。
// 用法：node tools/dev/check-snapshots.mjs（只读，在项目根目录运行）
// 2026-11-28 多 Agent 进度同步核查时写的（见 docs/engineering/SYNC-AUDIT-2026-11-28.md）。
import { execFileSync } from 'node:child_process'

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const git = (...a) => execFileSync('git', ['-c', 'core.quotepath=false', ...a], { encoding: 'utf8', maxBuffer: 1 << 28 })
const tryGit = (...a) => {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...a], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return null
  }
}
const SKIP = /^(\.eng\/|TASKS\.md$|PROGRESS\.md$|HANDOVER\.md$|BLOCKERS\.md$|docs\/TRACEABILITY\.md$)/

function compare(label, base, snap) {
  const rows = git('diff', '--name-status', '--no-renames', base, snap).trim().split('\n').filter(Boolean)
  const files = rows.map((l) => l.split('\t')).filter(([, f]) => !SKIP.test(f))
  let same = 0
  let kept = 0
  let delOk = 0
  const suspect = []
  for (const [st, f] of files) {
    const inMain = tryGit('show', `main:${f}`)
    if (st === 'D') {
      if (inMain === null) delOk++
      else suspect.push(`快照里删了、main 里还在：${f}`)
      continue
    }
    const inSnap = git('show', `${snap}:${f}`)
    if (inMain === null) {
      suspect.push(`快照里有、main 里没有：${f}`)
      continue
    }
    if (inMain === inSnap) {
      same++
      continue
    }
    // 快照相对基准新增的行，在 main 里还能找到多少
    const added = git('diff', '-U0', base, snap, '--', f)
      .split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
      .map((l) => l.slice(1).trim())
      .filter((l) => l.length > 8)
    const mainLines = new Set(inMain.split('\n').map((l) => l.trim()))
    const hit = added.filter((l) => mainLines.has(l)).length
    const ratio = added.length ? hit / added.length : 1
    if (ratio >= 0.6) kept++
    else suspect.push(`新增行只有 ${Math.round(ratio * 100)}% 留在 main：${f}（${added.length} 行）`)
  }
  console.log(`${label}：${files.length} 个文件 · 与 main 相同 ${same} · main 已演进且保留了改动 ${kept} · 删除已同步 ${delOk} · 需人工看 ${suspect.length}`)
  for (const s of suspect.slice(0, 20)) console.log(`    ${s}`)
  if (suspect.length > 20) console.log(`    ……另有 ${suspect.length - 20} 条`)
}

for (const r of git('for-each-ref', '--format=%(refname)', 'refs/eng/wip').trim().split('\n').filter(Boolean)) {
  const parent = tryGit('rev-parse', '--verify', '-q', `${r}^`)?.trim() || EMPTY_TREE
  compare(r.replace('refs/eng/wip/', 'wip '), parent, r)
}
for (const r of git('for-each-ref', '--format=%(refname)', 'refs/codex').trim().split('\n').filter(Boolean)) {
  const ms = Number(r.split('/').at(-2))
  const d = Number.isFinite(ms) ? new Date(ms) : null
  if (!d || Number.isNaN(d.getTime())) {
    console.log(`codex 快照 ${r}：时间戳异常（跳过）`)
    continue
  }
  const when = d.toISOString()
  const base = tryGit('rev-list', '-1', `--before=${when}`, 'main')?.trim() || EMPTY_TREE
  const snap = tryGit('rev-parse', '--verify', '-q', r)?.trim()
  if (!snap) continue
  compare(`codex 快照 ${when.slice(0, 16)}（对比当时的 ${base === EMPTY_TREE ? '空树' : base.slice(0, 7)}）`, base, snap)
}
