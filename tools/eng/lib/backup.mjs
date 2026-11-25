// 本地备份：Git 包 + 未提交的工作 + .eng 状态 + 可选的数据库导出。密钥文件不进备份。绝不写原项目目录。
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertFreshTarget } from './checkpoint.mjs'
import { git, headOf, isRepo, worktrees } from './git.mjs'
import { loadState, makeCtx, mutate, readProject } from './store.mjs'
import { verify } from './verify.mjs'
import { canonical, EngError, fail, intOpt, nowIso, pretty, sha256, usage } from './util.mjs'

const SECRET_RES = [/^\.env$/, /^\.env\..+$/, /\.pem$/, /\.key$/, /\.p12$/, /^id_rsa/, /^id_ed25519/]
export function isSecretPath(rel) {
  const base = path.basename(rel)
  if (base === '.env.example') return false
  return SECRET_RES.some((re) => re.test(base))
}
const HEAVY = new Set(['.git', 'node_modules', '.tools', '.data', '.backups'])

function destOf(ctx, o, project) {
  const d = (o.dest && o.dest !== true ? o.dest : null) || process.env.ENG_BACKUP_DIR || project?.backup?.dest || path.join(ctx.root, '.backups')
  return path.resolve(ctx.root, d)
}
function fileSha(file) {
  const h = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(1 << 20)
    let n
    for (;;) {
      n = fs.readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      h.update(buf.subarray(0, n))
    }
  } finally {
    fs.closeSync(fd)
  }
  return h.digest('hex')
}
function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, base, out)
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'))
  }
  return out.sort()
}
function tarCreate(out, cwd, relFiles) {
  const list = path.join(os.tmpdir(), `eng-tar-list-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
  fs.writeFileSync(list, relFiles.length ? `${relFiles.join('\0')}\0` : '')
  try {
    const r = spawnSync('tar', ['-czf', out, '-C', cwd, '--null', '-T', list], { encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } })
    if (r.status !== 0) throw fail('tar_failed', `打包失败：${(r.stderr || '').trim()}`)
  } finally {
    fs.rmSync(list, { force: true })
  }
}
function tarExtract(file, dest) {
  const r = spawnSync('tar', ['-xzf', file, '-C', dest], { encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } })
  if (r.status !== 0) throw fail('tar_failed', `解包失败：${(r.stderr || '').trim()}`)
}

function uncommittedFiles(dir, excluded) {
  // 已修改或未跟踪且未被忽略的文件；不是 Git 仓库时取全部文件（跳过体积大的可重建目录）
  let files
  if (isRepo(dir)) {
    const r = git(dir, ['ls-files', '-m', '-o', '--exclude-standard', '-z'])
    files = [...new Set(r.stdout.split('\0').filter(Boolean))]
  } else {
    files = []
    const rec = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (d === dir && HEAVY.has(e.name)) continue
        const full = path.join(d, e.name)
        if (e.isDirectory()) rec(full)
        else if (e.isFile()) files.push(path.relative(dir, full).split(path.sep).join('/'))
      }
    }
    rec(dir)
  }
  return files.filter((f) => {
    if (f.includes('\n')) return false
    if (f.startsWith('.eng/runtime/') || f.startsWith('.eng/locks/') || f.startsWith('.eng/quarantine/')) return false
    let st
    try { st = fs.lstatSync(path.join(dir, f)) } catch { return false }
    if (!st.isFile() && !st.isSymbolicLink()) return false
    if (isSecretPath(f)) { excluded.push(f); return false }
    return true
  }).sort()
}

export function backupCreate(ctx, o) {
  const project = readProject(ctx)
  if (!project) throw fail('project_missing', '还没有初始化')
  const dest = destOf(ctx, o, project)
  const ts = nowIso()
  const stamp = `${ts.slice(0, 10).replace(/-/g, '')}-${ts.slice(11, 19).replace(/:/g, '')}`
  const parent = path.join(dest, project.project_id)
  let id = `BK-${stamp}`
  for (let n = 2; fs.existsSync(path.join(parent, id)); n++) id = `BK-${stamp}-${n}`
  const dir = path.join(parent, id)
  fs.mkdirSync(dir, { recursive: true })
  const excluded = []
  const notes = []
  const repo = isRepo(ctx.root)
  const head = repo ? headOf(ctx.root) : null
  if (repo && head) {
    const r = git(ctx.root, ['bundle', 'create', path.join(dir, 'repo.bundle'), '--all'])
    if (r.status !== 0) notes.push(`git bundle 失败：${r.stderr}`)
  } else notes.push(repo ? '仓库还没有提交，没有生成 repo.bundle' : '这里不是 Git 仓库，没有生成 repo.bundle')
  tarCreate(path.join(dir, 'worktree.tar.gz'), ctx.root, uncommittedFiles(ctx.root, excluded))
  if (repo) {
    const real = (x) => { try { return fs.realpathSync(x) } catch { return path.resolve(x) } }
    const others = worktrees(ctx.root).filter((w) => fs.existsSync(w.path) && real(w.path) !== real(ctx.root))
    others.forEach((w, i) => {
      fs.mkdirSync(path.join(dir, 'worktrees'), { recursive: true })
      const ex = []
      tarCreate(path.join(dir, 'worktrees', `${i + 1}.tar.gz`), w.path, uncommittedFiles(w.path, ex))
      fs.writeFileSync(path.join(dir, 'worktrees', `${i + 1}.json`), JSON.stringify({ path: w.path, branch: w.branch, head: w.head }, null, 2))
      excluded.push(...ex.map((f) => `${w.path}:${f}`))
    })
  }
  const engFiles = walk(ctx.p.eng, ctx.root).filter((f) => !/^\.eng\/(runtime|locks|quarantine)\//.test(f))
  tarCreate(path.join(dir, 'eng-state.tar.gz'), ctx.root, engFiles)
  fs.mkdirSync(path.join(dir, 'db'), { recursive: true })
  const dumpCmd = project.backup?.db_dump_cmd
  if (dumpCmd && !o['no-db']) {
    const outFile = path.join(dir, 'db', 'database.dump')
    const r = spawnSync('sh', ['-c', dumpCmd], { cwd: ctx.root, encoding: 'utf8', env: { ...process.env, ENG_DB_DUMP_OUT: outFile }, timeout: 15 * 60 * 1000 })
    if (r.status !== 0 || !fs.existsSync(outFile)) {
      fs.rmSync(outFile, { force: true })
      fs.writeFileSync(path.join(dir, 'db', 'SKIPPED.txt'), `数据库导出失败（退出码 ${r.status}）：${(r.stderr || '').trim().split('\n').slice(-3).join(' / ')}\n沙盒里连不了本机数据库：需要带数据库的备份时，对 backup create 这条命令单独申请脱离沙盒。\n`)
      notes.push('数据库导出失败，见 db/SKIPPED.txt')
    }
  } else fs.writeFileSync(path.join(dir, 'db', 'SKIPPED.txt'), dumpCmd ? '本次带了 --no-db，没有导出数据库。\n' : '没有配置数据库导出命令（project set --db-dump-cmd）。\n')
  const files = walk(dir).map((rel) => ({ path: rel, size: fs.statSync(path.join(dir, rel)).size, sha256: fileSha(path.join(dir, rel)) }))
  const manifest = { schema: 1, id, created_at: ts, project_id: project.project_id, label: o.label && o.label !== true ? o.label : null, git_head: head, files, excluded_secrets: [...new Set(excluded)].sort(), notes }
  manifest.sha256 = sha256(canonical(manifest))
  fs.writeFileSync(path.join(dir, 'MANIFEST.json'), pretty(manifest))
  const record = { id, dir, created_at: ts, label: manifest.label, git_head: head, size: files.reduce((n, f) => n + f.size, 0), has_db: files.some((f) => f.path === 'db/database.dump') }
  mutate(ctx, (_s, emit) => emit('backup.created', { record }))
  const keep = project.backup?.keep
  if (Number.isInteger(keep) && keep > 0) prune(ctx, parent, keep)
  return { backup: record, manifest }
}

export function backupVerify(_ctx, dir) {
  if (!dir) throw usage('用法：backup verify <目录>')
  const d = path.resolve(dir)
  const problems = []
  let m
  try {
    m = JSON.parse(fs.readFileSync(path.join(d, 'MANIFEST.json'), 'utf8'))
  } catch (e) {
    return { ok: false, problems: [{ code: 'manifest_missing', detail: `读不了 MANIFEST.json：${e.message}` }] }
  }
  const { sha256: recorded, ...rest } = m
  if (recorded !== sha256(canonical(rest))) problems.push({ code: 'manifest_hash_mismatch', detail: '清单自身的哈希对不上' })
  const listed = new Set()
  for (const f of m.files || []) {
    listed.add(f.path)
    const full = path.join(d, f.path)
    if (!path.resolve(full).startsWith(d + path.sep)) { problems.push({ code: 'file_path_invalid', detail: f.path }); continue }
    if (!fs.existsSync(full)) { problems.push({ code: 'file_missing', detail: f.path }); continue }
    if (fs.statSync(full).size !== f.size || fileSha(full) !== f.sha256) problems.push({ code: 'file_hash_mismatch', detail: f.path })
  }
  for (const rel of walk(d)) if (rel !== 'MANIFEST.json' && !listed.has(rel)) problems.push({ code: 'file_unlisted', detail: rel })
  const bundle = path.join(d, 'repo.bundle')
  if (fs.existsSync(bundle)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-bundle-verify-'))
    try {
      spawnSync('git', ['init', '-q', '--bare', tmp], { encoding: 'utf8' })
      const r = spawnSync('git', ['bundle', 'verify', bundle], { cwd: tmp, encoding: 'utf8' })
      if (r.status !== 0) problems.push({ code: 'bundle_invalid', detail: (r.stderr || '').trim().split('\n').pop() })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  return { ok: problems.length === 0, problems, id: m.id, files: (m.files || []).length }
}

export function backupRestore(ctx, dir, o) {
  if (!dir) throw usage('用法：backup restore <目录> --to <新目录>')
  const d = path.resolve(dir)
  const target = assertFreshTarget(ctx, o.to)
  const v = backupVerify(ctx, d)
  if (!v.ok) throw new EngError('backup_invalid', `备份校验未通过，拒绝恢复：${v.problems.map((p) => `${p.code}(${p.detail})`).slice(0, 5).join('、')}`, 5)
  fs.mkdirSync(target, { recursive: true })
  const bundle = path.join(d, 'repo.bundle')
  let gitHead = null
  if (fs.existsSync(bundle)) {
    const c = spawnSync('git', ['clone', '-q', bundle, target], { encoding: 'utf8' })
    if (c.status !== 0) throw fail('git_failed', `从备份克隆失败：${(c.stderr || '').trim()}`)
    git(target, ['fetch', '-q', 'origin', '+refs/eng/*:refs/eng/*', '+refs/tags/*:refs/tags/*', '+refs/heads/*:refs/remotes/origin/*'])
    // 把备份时的本地分支都还原出来（克隆只会建出当前分支）
    const heads = git(target, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/'])
    for (const ref of heads.stdout.split('\n').filter(Boolean)) {
      const name = ref.replace(/^origin\//, '')
      if (name === 'HEAD' || !name) continue
      if (!git(target, ['rev-parse', '-q', '--verify', `refs/heads/${name}`]).stdout.trim()) git(target, ['branch', '-q', name, ref])
    }
    gitHead = headOf(target)
  }
  for (const f of ['worktree.tar.gz', 'eng-state.tar.gz']) if (fs.existsSync(path.join(d, f))) tarExtract(path.join(d, f), target)
  const vr = verify(makeCtx({ root: target }))
  return { restored_to: target, git_head: gitHead, verify_ok: vr.ok, problems: vr.problems, has_db_dump: fs.existsSync(path.join(d, 'db', 'database.dump')) }
}

function prune(ctx, parent, keep) {
  let dirs = []
  try {
    dirs = fs.readdirSync(parent).filter((n) => /^BK-\d{8}-\d{6}(-\d+)?$/.test(n)).sort()
  } catch {}
  const drop = dirs.slice(0, Math.max(0, dirs.length - keep))
  for (const n of drop) fs.rmSync(path.join(parent, n), { recursive: true, force: true })
  if (drop.length) mutate(ctx, (_s, emit) => emit('backup.pruned', { ids: drop }))
  return { kept: dirs.length - drop.length, removed: drop }
}

export function backupPrune(ctx, o) {
  const project = readProject(ctx)
  if (!project) throw fail('project_missing', '还没有初始化')
  const keep = intOpt(o, 'keep', project.backup?.keep ?? 10)
  if (keep < 1) throw usage('--keep 至少为 1')
  return prune(ctx, path.join(destOf(ctx, o, project), project.project_id), keep)
}

export function backupList(ctx, o) {
  const project = readProject(ctx)
  const state = loadState(ctx)
  const parent = path.join(destOf(ctx, o, project), project?.project_id ?? '')
  let onDisk = []
  try {
    onDisk = fs.readdirSync(parent).filter((n) => /^BK-\d{8}-\d{6}(-\d+)?$/.test(n)).sort()
  } catch {}
  const recs = Object.values(state.backups).sort((a, b) => (a.id < b.id ? -1 : 1)).map((b) => ({ ...b, exists: fs.existsSync(b.dir) }))
  return { dest: parent, backups: recs, on_disk: onDisk }
}
