#!/usr/bin/env node
// node --import tsx infra/deploy/release-manifest.mjs create <stage> <commit>
// node --import tsx infra/deploy/release-manifest.mjs verify <stage> <commit> <manifest>
// 只读、独占、脱敏的候选暂存树。提交号由调用者提供；不证明产物来源、已部署或能够回滚。
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

const MiB = 1024 * 1024
const manifestLimit = 8 * MiB
const nextFiles = ['BUILD_ID', 'build-manifest.json', 'routes-manifest.json', 'prerender-manifest.json', 'required-server-files.json']
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// 只收候选产物；未知种类不能静默省略。名称过滤不能证明内容已脱敏。
const artifact = /\.(?:[cm]?js|json|map|wasm|css|rsc|html|body|meta|action|png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|otf|eot)$/i
const runtimeMaterial = /(?:^|[._-])(?:secrets?|credentials?|passwords?|api[_-]?key|key|pem|pfx|p12|env|backups?|bak|logs?|dumps?|sqlite3?|sql|db)(?:$|[._-])/i
const privateConfig = /^(?:(?:production|local|private|runtime|database)[._-])?(?:config|settings|appsettings|tokens?)(?:[._-].*)?\.json$/i

function check(condition) {
  if (!condition) throw new Error('invalid_input')
}

// 拒绝包含软链接的外部路径；树内各层另以 lstat 核对，不追随目录链接。
function externalPath(arg) {
  check(arg.trim() && !arg.split(sep).includes('..'))
  const path = resolve(arg)
  check(realpathSync.native(path) === path)
  return path
}

function readRegular(path, limit) {
  const info = lstatSync(path)
  check(info.isFile() && info.nlink === 1 && info.size <= limit)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    check(opened.isFile() && opened.dev === info.dev && opened.ino === info.ino && opened.size === info.size)
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null)
      check(n > 0)
      offset += n
    }
    const end = fstatSync(fd)
    check(end.nlink === 1 && end.size === info.size && end.ctimeMs === info.ctimeMs)
    return bytes
  } finally {
    closeSync(fd)
  }
}

function inventory(root) {
  let remainingEntries = 10_000
  let remainingBytes = 512 * MiB

  // 先限量逐项枚举。固定层只接受约定的目录结构，不把仓库或运行目录当成暂存树。
  function entries(dir, required) {
    check(lstatSync(dir).isDirectory())
    const names = []
    const cursor = opendirSync(dir, { encoding: 'buffer' })
    try {
      for (let entry = cursor.readSync(); entry; entry = cursor.readSync()) {
        check(--remainingEntries >= 0)
        const name = utf8.decode(entry.name)
        if (required) check(required.includes(name))
        names.push(name)
      }
    } finally {
      cursor.closeSync()
    }
    if (required) check(names.length === required.length)
    return names
  }

  function read(path, limit = 32 * MiB) {
    const bytes = readRegular(path, Math.min(limit, remainingBytes))
    remainingBytes -= bytes.length
    return bytes
  }

  entries(root, ['pnpm-lock.yaml', 'apps', 'packages'])
  entries(join(root, 'apps'), ['admin'])
  entries(join(root, 'apps/admin'), ['.next'])
  entries(join(root, 'packages'), ['db'])
  entries(join(root, 'packages/db'), ['migrations'])
  const lock = read(join(root, 'pnpm-lock.yaml'))
  check(lock.length > 0)

  const build = join(root, 'apps/admin/.next')
  entries(build, [...nextFiles, 'server', 'static'])
  const files = []
  let buildId
  for (const path of nextFiles) {
    const bytes = read(join(build, path), path === 'BUILD_ID' ? 129 : undefined)
    check(bytes.length > 0)
    if (path === 'BUILD_ID') {
      const id = utf8.decode(bytes)
      check(/^[a-zA-Z0-9_-]{1,128}\n?$/.test(id))
      buildId = id.trimEnd()
    }
    files.push({ path, sha256: sha256(bytes) })
  }

  function walk(prefix, depth) {
    let hasScript = false
    for (const name of entries(join(build, prefix))) {
      check(!name.startsWith('.') && !/[\p{Cc}\\]/u.test(name))
      check(!/^(node_modules|pgdata|private|config)$/i.test(name) && !runtimeMaterial.test(name))
      const path = prefix + '/' + name
      check(depth < 32 && Buffer.byteLength(path) <= 512)
      const target = join(build, path)
      if (lstatSync(target).isDirectory()) {
        if (walk(path, depth + 1)) hasScript = true
      } else {
        check(artifact.test(name) && !privateConfig.test(name))
        const bytes = read(target)
        if (name.endsWith('.js') && bytes.length > 0) hasScript = true
        files.push({ path, sha256: sha256(bytes) })
      }
    }
    return hasScript
  }
  check(walk('server', 1) && walk('static', 1))
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  // 正式迁移器会把 SQL 全部读入内存。先限制总量、验证原字节，再核对它实际读到的有序全量集合。
  const sqlDir = join(root, 'packages/db/migrations')
  const raw = new Map()
  let sqlBudget = 16 * MiB
  for (const name of entries(sqlDir)) {
    check(/^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    const bytes = read(join(sqlDir, name), Math.min(MiB, sqlBudget))
    check(bytes.length > 0)
    utf8.decode(bytes)
    sqlBudget -= bytes.length
    raw.set(name, sha256(bytes))
  }
  check(raw.size > 0)
  return { lockSha256: sha256(lock), buildId, files, sqlDir, raw }
}

async function run(args) {
  const [mode, stage, commit, manifest] = args
  check((mode === 'create' && args.length === 3) || (mode === 'verify' && args.length === 4))
  check(/^[0-9a-f]{40}$/.test(commit) && !/^0+$/.test(commit))
  const root = externalPath(stage)
  const { lockSha256, buildId, files, sqlDir, raw } = inventory(root)
  const { loadMigrations } = await import('../../packages/db/src/migrations.ts')
  const migrations = loadMigrations(sqlDir).map(({ name, sha256 }) => {
    check(raw.get(name) === sha256)
    return { name, sha256 }
  })
  check(migrations.length === raw.size)
  const bytes = Buffer.from(JSON.stringify({ schema: 1, source: 'caller', commit, lockSha256, buildId, files, migrations }) + '\n')
  check(bytes.length <= manifestLimit)
  if (mode === 'create') {
    process.stdout.write(bytes)
    return 0
  }
  // 只做字节比较，不信任清单里的路径、字段或声明；清单必须独立保管在暂存树之外。
  const path = externalPath(manifest)
  check(!path.startsWith(root + sep))
  if (bytes.equals(readRegular(path, manifestLimit))) return 0
  console.error('候选构建与清单不一致。')
  return 1
}

try {
  process.exitCode = await run(process.argv.slice(2))
} catch {
  console.error('无法核验候选构建：请检查参数、暂存树与清单。')
  process.exitCode = 2
}
