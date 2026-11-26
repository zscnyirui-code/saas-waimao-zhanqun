#!/usr/bin/env node
// 备份与恢复演练（ENG-06）：在真实项目上做一次 backup create → backup verify → backup restore 到新目录 → 在新目录里 verify 与 recover。
//   node tools/accept/drill-backup.mjs [--dest <备份目录>] [--keep]
// 默认备份写到项目的 .backups/（不入库）；恢复到系统临时目录下新建的目录，演练结束后保留路径供检查（--keep 不删备份）。
// 它不碰原项目的工作区与 .eng/ 内容（除了 backup create 记一条事件），不需要网络，不需要脱离沙盒。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

// 1. 创建备份
const created = eng(['backup', 'create', '--label', 'ENG-06 演练', ...(dest ? ['--dest', dest] : [])])
if (!created.ok) fail('backup create 没有成功')
const dir = created.data?.backup?.dir ?? created.data?.dir ?? created.data?.path
if (!dir || !fs.existsSync(dir)) fail(`没拿到备份目录（返回：${JSON.stringify(created.data).slice(0, 300)}）`)
const excluded = created.data?.backup?.excluded_secrets ?? created.data?.excluded_secrets ?? []
process.stdout.write(`  备份目录：${dir}\n  排除的密钥类文件：${excluded.length ? excluded.join('、') : '（无）'}\n`)

// 2. 校验备份
if (!eng(['backup', 'verify', dir]).ok) fail('backup verify 没过')

// 3. 恢复到新目录
const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'eng-restore-drill-')), 'project')
if (!eng(['backup', 'restore', dir, '--to', target]).ok) fail('backup restore 没成功')

// 4. 先比对（任何写命令之前）：恢复出来的事件日志是原项目事件日志的前缀（原项目在备份之后可能又追加了事件）
const origEvents = fs.readFileSync(path.join(ROOT, '.eng/events.jsonl'), 'utf8')
const restoredEvents = fs.readFileSync(path.join(target, '.eng/events.jsonl'), 'utf8')
if (restoredEvents.length === 0 || !origEvents.startsWith(restoredEvents)) fail('恢复出来的事件日志不是原项目事件日志的前缀')
process.stdout.write(`  事件日志：恢复出 ${restoredEvents.split('\n').filter(Boolean).length} 条，与原项目一致\n`)
// 密钥类文件不该出现在恢复出来的目录里
for (const f of ['.env', '.data/secrets.json']) if (fs.existsSync(path.join(target, f))) fail(`恢复出来的目录里出现了不该备份的文件：${f}`)

// 5. 状态完整性 → 恢复流程 → 审计。新目录里没有原项目的锁文件，进行中的任务要先由 recover 标成中断，审计才一致——这就是恢复的设计顺序
const v = eng(['verify', '--root', target])
if (!v.ok) fail('恢复出来的目录 verify 没过')
const rec = eng(['recover', '--root', target])
if (!rec.ok) fail('恢复出来的目录 recover 报错')
const a = eng(['audit', '--root', target])
if (!a.ok) fail(`recover 之后 audit 仍有差异：${JSON.stringify(a.data?.problems ?? a.error).slice(0, 400)}`)

process.stdout.write(`\n演练通过：备份 ${dir} → 恢复到 ${target}；恢复后的 verify、recover、audit 都通过。\n`)
process.exit(0)
