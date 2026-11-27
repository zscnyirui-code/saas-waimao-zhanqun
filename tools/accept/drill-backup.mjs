#!/usr/bin/env node
// 备份与恢复演练（ENG-06）：在真实项目上做一次 backup create → backup verify → backup restore 到新目录 → 核对恢复结果 →
// 在新目录里 verify、recover、audit。
//   node tools/accept/drill-backup.mjs [--dest <备份目录>]
// 默认备份写到项目的 .backups/（不入库）；恢复到系统临时目录下新建的目录。备份与恢复目录都保留，路径打印出来供检查。
// 核对：事件日志、HEAD 与备份清单的 git_head 一致、HEAD 里的文件都检出了、备份时已删除的没复活；
// 密钥不进备份——恢复目录里出现密钥类文件、或工作区里排除了的密钥类文件其实已进了 Git 对象，都算演练失败；
// 只在别的引用或历史提交里的密钥类文件打印警告（清单 secrets_in_git 里有完整列表）。
// 它不碰原项目的工作区与 .eng/ 内容（除了 backup create 记一条事件），不往项目里放任何文件（诱饵文件也不放），
// 不需要网络，不需要脱离沙盒。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSecretPath } from '../eng/lib/secret-paths.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = path.join(ROOT, 'tools/eng/cli.mjs')
const args = process.argv.slice(2)
const destIdx = args.indexOf('--dest')
const dest = destIdx >= 0 ? args[destIdx + 1] : null

const steps = []
function eng(argv, cwd = ROOT) {
  const r = spawnSync(process.execPath, [CLI, ...argv, '--json'], { cwd, encoding: 'utf8', timeout: 10 * 60_000, maxBuffer: 64 * 1024 * 1024 })
  let out = null
  try {
    out = JSON.parse((r.stdout || '').trim().split('\n').filter(Boolean).pop() || 'null')
  } catch {
    out = null
  }
  const step = { cmd: `eng ${argv.join(' ')}`, exit: r.status, ok: r.status === 0 && out?.ok !== false, data: out?.data ?? null, error: out?.error ?? (r.status !== 0 ? (r.stderr || '').split('\n').filter((l) => l && !l.includes('trust settings')).slice(-3).join(' | ') : null) }
  steps.push(step)
  process.stdout.write(`${step.ok ? '✓' : '✗'} ${step.cmd}${step.ok ? '' : `  → ${JSON.stringify(step.error)}`}\n`)
  return step
}
const fail = (msg) => {
  process.stdout.write(`演练失败：${msg}\n`)
  process.exit(1)
}
/** 在 dir 里跑 git（只读的查询），返回 {status, stdout} */
function gitIn(dir, argv) {
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotepath=false', ...argv], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  return { status: r.status, stdout: r.stdout || '' }
}
const lexists = (file) => {
  try {
    fs.lstatSync(file)
    return true
  } catch {
    return false
  }
}
const list = (xs, n = 10) => `${xs.slice(0, n).join('、')}${xs.length > n ? ` 等 ${xs.length} 个` : ''}`

// 1. 创建备份
const created = eng(['backup', 'create', '--label', 'ENG-06 演练', ...(dest ? ['--dest', dest] : [])])
if (!created.ok) fail('backup create 没有成功')
const dir = created.data?.backup?.dir
const manifest = created.data?.manifest
if (!dir || !fs.existsSync(dir) || !manifest) fail(`没拿到备份目录或清单（返回：${JSON.stringify(created.data).slice(0, 300)}）`)
// 排除的密钥类文件只记在这次备份的 MANIFEST 里（backup 记录里没有这个字段）
const excluded = Array.isArray(manifest.excluded_secrets) ? manifest.excluded_secrets : []
const inGit = Array.isArray(manifest.secrets_in_git) ? manifest.secrets_in_git : []
const deleted = Array.isArray(manifest.deleted) ? manifest.deleted : []
const gone = new Set(deleted)
process.stdout.write(`  备份目录：${dir}\n  排除的密钥类文件：${excluded.length ? excluded.join('、') : '（无）'}\n`)
if (inGit.length) process.stdout.write(`  ⚠ 已进了 Git 对象、随 repo.bundle 进入备份的密钥类文件：${list(inGit.map((s) => s.path), 20)}（见 MANIFEST.secrets_in_git）\n`)
for (const n of manifest.notes ?? []) process.stdout.write(`  注意：${n}\n`)

// 2. 校验备份
if (!eng(['backup', 'verify', dir]).ok) fail('backup verify 没过')

// 3. 恢复到新目录
const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'eng-restore-drill-')), 'project')
if (!eng(['backup', 'restore', dir, '--to', target]).ok) fail('backup restore 没成功')

// 4. 先比对（任何写命令之前）
// 4.1 恢复出来的事件日志是原项目事件日志的前缀（原项目在备份之后可能又追加了事件）
const origEvents = fs.readFileSync(path.join(ROOT, '.eng/events.jsonl'), 'utf8')
const restoredEvents = fs.readFileSync(path.join(target, '.eng/events.jsonl'), 'utf8')
if (restoredEvents.length === 0 || !origEvents.startsWith(restoredEvents)) fail('恢复出来的事件日志不是原项目事件日志的前缀')
process.stdout.write(`  事件日志：恢复出 ${restoredEvents.split('\n').filter(Boolean).length} 条，与原项目一致\n`)

// 4.2 Git：原项目有提交，备份就必须带着它；恢复出来的 HEAD 正是备份时的 HEAD
const origHead = gitIn(ROOT, ['rev-parse', '--verify', '-q', 'HEAD'])
if (origHead.status === 0 && !manifest.git_head) fail('原项目有提交，备份清单里却没有 git_head（repo.bundle 没进备份）')
let tracked = []
if (manifest.git_head) {
  const head = gitIn(target, ['rev-parse', '--verify', '-q', 'HEAD'])
  if (head.status !== 0 || head.stdout.trim() !== manifest.git_head) fail(`恢复出来的 HEAD（${head.stdout.trim() || '无'}）不是备份时的 ${manifest.git_head}`)
  const ls = gitIn(target, ['ls-tree', '-r', '-z', '--name-only', 'HEAD'])
  if (ls.status !== 0) fail('列不出恢复目录 HEAD 里的文件')
  tracked = ls.stdout.split('\0').filter(Boolean)
  // 抽查工作区：HEAD 里的文件除了备份时已删除的，都应该检出来了
  const missing = tracked.filter((f) => !gone.has(f) && !lexists(path.join(target, f)))
  if (missing.length) fail(`恢复目录里缺了 HEAD 里的文件：${list(missing)}`)
  process.stdout.write(`  Git：HEAD ${manifest.git_head.slice(0, 12)} 与备份时一致，检出 ${tracked.length - deleted.length} 个文件\n`)
}
// 4.3 备份时已删除的文件不能“复活”
const revived = deleted.filter((f) => lexists(path.join(target, f)))
if (revived.length) fail(`备份时已删除的文件在恢复目录里又出现了：${list(revived)}`)
if (deleted.length) process.stdout.write(`  已删除的文件：${deleted.length} 个，恢复后仍是删除状态\n`)

// 4.4 密钥不进备份：恢复出来的工作区里不能有密钥类文件——这次排除的、提交在 HEAD 里随检出出现的、.env 与 .data/secrets.json；
//     工作区里排除了的密钥类文件也不能已经进了 Git 对象（那样“排除”是假的）。别的引用或历史里的只警告（上面已打印）
const onDisk = (f) => lexists(path.join(target, f))
const mainExcluded = excluded.filter((f) => !path.isAbsolute(f))
const leaked = [
  ...new Set([...mainExcluded.filter(onDisk), ...tracked.filter((f) => isSecretPath(f) && !gone.has(f) && onDisk(f)), ...['.env', '.data/secrets.json'].filter(onDisk)]),
]
if (leaked.length) fail(`恢复出来的目录里出现了不该备份的密钥类文件：${list(leaked)}${inGit.length ? '（已进了 Git 对象的，见 MANIFEST.secrets_in_git；要先从 Git 历史里清除）' : ''}`)
const fakeExcluded = mainExcluded.filter((f) => inGit.some((s) => s.path === f))
if (fakeExcluded.length) fail(`这些密钥类文件在工作区里被排除了，却已经进了 Git 对象、随 repo.bundle 进了备份：${list(fakeExcluded)}（见 MANIFEST.secrets_in_git）`)

// 5. 状态完整性 → 恢复流程 → 审计。新目录里没有原项目的锁文件，进行中的任务要先由 recover 标成中断，审计才一致——这就是恢复的设计顺序
const v = eng(['verify', '--root', target])
if (!v.ok) fail('恢复出来的目录 verify 没过')
const rec = eng(['recover', '--root', target])
if (!rec.ok) fail('恢复出来的目录 recover 报错')
const a = eng(['audit', '--root', target])
if (!a.ok) fail(`recover 之后 audit 仍有差异：${JSON.stringify(a.data?.problems ?? a.error).slice(0, 400)}`)

process.stdout.write(`\n演练通过：备份 ${dir} → 恢复到 ${target}；恢复后的 Git、文件、verify、recover、audit 都核对过。\n`)
process.exit(0)
