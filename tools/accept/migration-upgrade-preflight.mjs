#!/usr/bin/env node
// 离线前滚预检。只读清单和目标 SQL，不连库，更不调用会建表的 migrationStatus。
// 0 = 清单兼容；1 = 不可按现有顺序升级；2 = 输入不可信或无法完成检查。
import { lstatSync, readdirSync, readFileSync } from 'node:fs'

function requireValid(condition) {
  if (!condition) throw new Error('invalid_input')
}

function parseArgs(args) {
  const options = new Map()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const value = args[i + 1]
    requireValid((flag === '--history' || flag === '--migrations') && !options.has(flag))
    requireValid(value?.trim() && !value.startsWith('-'))
    options.set(flag, value)
  }
  requireValid(options.has('--history'))
  return options
}

const numberOf = (name) => Number(name.slice(0, 4))

function readHistory(path) {
  const info = lstatSync(path)
  requireValid(info.isFile() && info.size <= 8 * 1024 * 1024)
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))
  const rows = JSON.parse(raw)
  requireValid(Array.isArray(rows) && rows.length <= 10000)
  const applied = new Map()
  const numbers = new Set()
  for (const row of rows) {
    requireValid(row !== null && typeof row === 'object' && Object.keys(row).length === 2)
    const { name, sha256 } = row
    requireValid(typeof name === 'string' && /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    requireValid(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256))
    requireValid(!numbers.has(numberOf(name)))
    numbers.add(numberOf(name))
    applied.set(name, sha256)
  }
  // 上述字段名和值均不含冒号，每行应恰有两个分隔符。拒绝 JSON.parse 静默覆盖的重复键。
  requireValid((raw.match(/:/g)?.length ?? 0) === rows.length * 2)
  return applied
}

async function readTarget(directory) {
  // 复用正式迁移器的命名、重复编号、事务控制与哈希检查，不向它传测试用范围。
  const modulePath = '../../packages/db/src/migrations.ts'
  const { loadMigrations, MIGRATIONS_DIR } = process.features.typescript
    ? await import(modulePath)
    : await (await import('tsx/esm/api')).tsImport(modulePath, import.meta.url)
  const dir = directory ?? MIGRATIONS_DIR
  requireValid(lstatSync(dir).isDirectory())
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (file.name.endsWith('.sql')) requireValid(file.isFile())
  }
  const files = loadMigrations(dir)
  requireValid(files.length > 0)
  return new Map(files.map(({ name, sha256 }) => [name, sha256]))
}

function compare(applied, target) {
  const names = [...applied.keys()].sort()
  const latestApplied = names.at(-1) ?? null
  const max = latestApplied === null ? -1 : numberOf(latestApplied)
  const pending = [...target.keys()].filter((name) => !applied.has(name))
  const missing = names.filter((name) => !target.has(name))
  const modified = names.filter((name) => target.has(name) && target.get(name) !== applied.get(name))
  const outOfOrder = pending.filter((name) => numberOf(name) <= max)
  const ok = !missing.length && !modified.length && !outOfOrder.length
  return { ok, appliedCount: applied.size, targetCount: target.size, latestApplied, pending, missing, modified, outOfOrder }
}

try {
  const options = parseArgs(process.argv.slice(2))
  const applied = readHistory(options.get('--history'))
  const target = await readTarget(options.get('--migrations'))
  const report = compare(applied, target)
  console.log(JSON.stringify(report))
  process.exitCode = report.ok ? 0 : 1
} catch {
  // 异常可能含输入内容、SQL、绝对路径等，不直接输出。
  console.log(JSON.stringify({ ok: false, error: 'invalid_input' }))
  process.exitCode = 2
}
