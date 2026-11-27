// 本地备份（规格 §12.2）：Git 包 + 未提交的工作 + .eng 状态 + 可选的数据库导出。
// - 先在 <dest>/<project_id>/.tmp-<id>-<进程号>/ 里做完、写好 MANIFEST，再原子改名成正式的 BK-* 目录；
//   任何一步失败（git bundle、tar、写清单）都删掉临时目录、非零退出、不记备份。进程被强杀时只会留下 .tmp-* 半成品，
//   prune 与 list 不把它当备份。
// - 工作区里的密钥类文件不进打包，列在 excluded_secrets；已经进了 Git 对象的密钥类文件没法从 repo.bundle 里排除，
//   扫描后如实写进 secrets_in_git 与 notes，绝不声称“已排除”。
// - restore 绝不写原项目目录：目标落在项目之内（含任意子目录）一律拒绝。
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertFreshTarget } from './checkpoint.mjs'
import { git, headOf, isRepo, worktrees } from './git.mjs'
import { isSecretPath } from './secret-paths.mjs'
import { loadState, makeCtx, mutate, readProject } from './store.mjs'
import { canonical, conflict, EngError, fail, intOpt, nowIso, nowMs, pretty, sha256, usage } from './util.mjs'
import { verify } from './verify.mjs'

// 旧调用方从这里取，保持兼容；清单本身在 secret-paths.mjs
export { isSecretPath }

const HEAVY = new Set(['.git', 'node_modules', '.tools', '.data', '.backups'])
/** 正式备份目录的名字 */
const BK_RE = /^BK-\d{8}-\d{6}(-\d+)?$/
/** 半成品（临时目录）的名字：.tmp-<备份 ID>-<进程号> */
const TMP_RE = /^\.tmp-(BK-(\d{8})-(\d{6})(?:-\d+)?)-(\d+)$/
/** 半成品超过这么久、创建它的进程也不在了，才清理 */
const STALE_TMP_MS = 24 * 60 * 60 * 1000
/** .eng 里不进备份的瞬时目录 */
const ENG_TRANSIENT = /^\.eng\/(runtime|locks|quarantine)\//
/** store.mjs 原子写时的临时文件（写完就改名，打包时可能已经不在了） */
const ATOMIC_TMP = /\.tmp-\d+-[a-z0-9]+$/
/** 命令输出里最多列出多少个 Git 里的密钥类路径（完整列表在 MANIFEST.secrets_in_git） */
const SHOW_SECRETS = 20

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
/** 先列文件再打包：打包时正好撞上文件被改名或删掉（tar 报 Cannot stat）就重新列一次、再打一次；再失败才算失败 */
function packWithRetry(out, pack) {
  try {
    return pack(out)
  } catch (e) {
    if (e?.code !== 'tar_failed') throw e
    fs.rmSync(out, { force: true })
    return pack(out)
  }
}
function tarExtract(file, dest) {
  const r = spawnSync('tar', ['-xzf', file, '-C', dest], { encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } })
  if (r.status !== 0) throw fail('tar_failed', `解包失败：${(r.stderr || '').trim()}`)
}
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** 解析符号链接后的真实路径；路径还不存在时取它已存在的最近一级上级的真实路径，再接上不存在的部分 */
function realish(p) {
  const abs = path.resolve(String(p))
  let cur = abs
  const tail = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail)
    } catch {}
    const up = path.dirname(cur)
    if (up === cur) return abs
    tail.unshift(path.basename(cur))
    cur = up
  }
}

/**
 * target 是不是 dir 本身或落在 dir 之内。先解析符号链接，再逐级向上比对设备号与 inode：
 * 经符号链接、.. 写法、大小写不敏感的文件系统写成的路径都认得出来。
 */
function isWithin(target, dir) {
  let ds
  try {
    ds = fs.statSync(dir)
  } catch {
    return false
  }
  let cur = realish(target)
  for (;;) {
    try {
      const st = fs.statSync(cur)
      if (st.dev === ds.dev && st.ino === ds.ino) return true
    } catch {}
    const up = path.dirname(cur)
    if (up === cur) return false
    cur = up
  }
}

/** dir 落在 root 之内时返回它相对 root 的路径（/ 分隔），否则 null。用来把放在项目里的备份目的地排除出打包 */
function relInside(root, dir) {
  const r = path.relative(realish(root), realish(dir))
  if (!r || r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)) return null
  return r.split(path.sep).join('/')
}

// ---------------------------------------------------------------------------
// 未提交的工作（决定 1）
// ---------------------------------------------------------------------------

/** 路径能不能放进打包、写进清单：不含换行，不在 .eng 的瞬时目录里，不在 skip（落在项目里的备份目的地）之下 */
function packable(f, skip) {
  if (f.includes('\n') || ENG_TRANSIENT.test(f)) return false
  return !(skip && (f === skip || f.startsWith(`${skip}/`)))
}

function gitOut(dir, args, what) {
  const r = git(dir, args)
  if (r.status !== 0) throw fail('git_failed', `${what}失败：${r.stderr || `退出码 ${r.status}`}`)
  return r.stdout
}

/**
 * 返回一个函数：取 dir 下相对路径 f（/ 分隔）在磁盘上的 lstat；f 的任何一级上级不是真目录
 * （是符号链接、普通文件或不存在）时返回 null。只看 dir 之下的各级，dir 本身及其以上经不经符号链接不管。
 * 等同 git 的 has_symlink_leading_path：已跟踪的目录换成同名符号链接之后，git 把其下的文件都算作删除，
 * 这里也绝不穿过那个链接、把链接指向的目录里的同名文件当成“文件还在”（fs.lstatSync 只对最后一级不跟随链接）。
 * 各级上级的判定在一次收集里缓存。
 */
function onDiskStat(dir) {
  const realDir = new Map()
  const isRealDir = (rel) => {
    if (!realDir.has(rel)) {
      let ok = false
      try {
        const st = fs.lstatSync(path.join(dir, rel))
        ok = st.isDirectory() && !st.isSymbolicLink()
      } catch {}
      realDir.set(rel, ok)
    }
    return realDir.get(rel)
  }
  return (f) => {
    const segs = f.split('/')
    for (let i = 1; i < segs.length; i++) if (!isRealDir(segs.slice(0, i).join('/'))) return null
    try {
      return fs.lstatSync(path.join(dir, f))
    } catch {
      return null
    }
  }
}

/**
 * 未提交的工作：与 base（repo.bundle 里的 HEAD）比较——已暂存与未暂存的修改、已暂存的新文件、未跟踪且未被忽略的文件，
 * 内容取工作区当前的内容。与 base 相比已删除、磁盘上也确实不在的文件列进 deleted，restore 照此删除。
 * 被 .gitignore 忽略的文件不进包。还没有提交（base 为 null）时，索引里的文件与未跟踪的文件都算。
 * 不是 Git 仓库时取全部文件（跳过体积大的可重建目录）。密钥类文件不进包，路径记进 excluded。
 */
function uncommittedWork(dir, base, excluded, skip) {
  const names = new Set()
  const gone = []
  if (isRepo(dir)) {
    if (base) {
      // --no-renames：改名拆成“旧路径删除 + 新路径新增”；-z 输出是 状态\0路径\0 交替
      const parts = gitOut(dir, ['diff', '--name-status', '-z', '--no-renames', '--no-color', base, '--'], '列出与 HEAD 不同的文件').split('\0')
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const st = parts[i]
        const f = parts[i + 1]
        if (!st || !f) continue
        if (st.startsWith('D')) gone.push(f)
        else names.add(f)
      }
    } else {
      for (const f of gitOut(dir, ['ls-files', '-c', '-z'], '列出索引里的文件').split('\0')) if (f) names.add(f)
    }
    for (const f of gitOut(dir, ['ls-files', '-o', '--exclude-standard', '-z'], '列出未跟踪的文件').split('\0')) if (f) names.add(f)
  } else {
    const rec = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (d === dir && HEAVY.has(e.name)) continue
        const full = path.join(d, e.name)
        if (e.isDirectory()) rec(full)
        else if (e.isFile()) names.add(path.relative(dir, full).split(path.sep).join('/'))
      }
    }
    rec(dir)
  }
  // 上级经过符号链接的路径（git 本来不会列出，只可能是列出之后目录刚被换掉）不打包：tar 会顺着链接把别处的内容打进来
  const statOf = onDiskStat(dir)
  const files = [...names]
    .filter((f) => {
      if (!packable(f, skip)) return false
      const st = statOf(f)
      if (!st || (!st.isFile() && !st.isSymbolicLink())) return false
      if (isSecretPath(f)) {
        excluded.push(f)
        return false
      }
      return true
    })
    .sort()
  // 删除只记磁盘上确实不在了的（git rm --cached 之后文件还在、成了未跟踪的，不算删除：它已在上面的打包里）；
  // 同名的位置上现在是个目录（文件换成了目录）也算删除：restore 先删掉检出的文件，目录里的东西再从打包里解出来；
  // 某一级上级换成了符号链接或普通文件（目录换成了同名链接或文件）也算删除，即便链接指向的目录里恰好有同名文件：
  // restore 先删掉检出的这些文件、腾空那个目录，链接或文件本身再从打包里解出来
  const deleted = [...new Set(gone)]
    .filter((f) => {
      if (!packable(f, skip)) return false
      const st = statOf(f)
      return !st || st.isDirectory()
    })
    .sort()
  return { files, deleted }
}

// ---------------------------------------------------------------------------
// repo.bundle 与其中的密钥类文件（决定 2、决定 5）
// ---------------------------------------------------------------------------

/** repo.bundle 里实际带着的引用（git bundle list-heads 每行 "<oid> <引用名>"）；读不了返回 null */
function bundleHeads(bundle, cwd) {
  const r = spawnSync('git', ['bundle', 'list-heads', bundle], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) return null
  return r.stdout
    .split('\n')
    .map((l) => /^([0-9a-f]{40,64}) (.+)$/.exec(l.trim()))
    .filter(Boolean)
    .map((m) => ({ oid: m[1], ref: m[2] }))
}

/**
 * 包里带着哪些密钥类文件：对包里的每个引用 git ls-tree -r，再扫这些引用的全部提交历史
 * （已经从最新的树里删掉、但还留在旧提交里的文件同样随包带走）。
 * 返回 { list:[{path, refs:[引用名…]}], errors:[…] }；refs 为空表示只在历史提交里。
 */
function secretsInBundle(root, heads) {
  const refsByOid = new Map()
  for (const h of heads) refsByOid.set(h.oid, [...(refsByOid.get(h.oid) ?? []), h.ref])
  const found = new Map()
  const errors = []
  const oids = [...refsByOid.keys()]
  for (const oid of oids) {
    const r = git(root, ['ls-tree', '-r', '-z', '--name-only', oid])
    if (r.status !== 0) {
      // 指向 blob 的引用没有树可列；别的失败如实记下
      if (git(root, ['cat-file', '-t', oid]).stdout.trim() !== 'blob') errors.push(`git ls-tree ${oid.slice(0, 12)} 失败：${r.stderr}`)
      continue
    }
    for (const f of r.stdout.split('\0')) {
      if (!f || !isSecretPath(f)) continue
      if (!found.has(f)) found.set(f, new Set())
      for (const ref of refsByOid.get(oid)) found.get(f).add(ref)
    }
  }
  if (oids.length) {
    // 只有提交（或指向提交的标签）才有历史：先剥成提交，剥不了的跳过
    const peel = spawnSync('git', ['cat-file', '--batch-check'], { cwd: root, encoding: 'utf8', input: oids.map((o) => `${o}^{commit}\n`).join(''), maxBuffer: 64 * 1024 * 1024 })
    const commits = [...new Set((peel.stdout || '').split('\n').map((l) => /^([0-9a-f]{40,64}) commit /.exec(l)?.[1]).filter(Boolean))]
    if (peel.status !== 0) errors.push(`git cat-file 失败：${(peel.stderr || '').trim()}`)
    if (commits.length) {
      // log.showRoot 显式打开：根提交里的文件也要列出来（仓库配置可能把它关了）
      const h = git(root, ['-c', 'log.showRoot=true', 'log', '--stdin', '-z', '--name-only', '--format=', '--no-renames', '--no-color', '-m'], { input: `${commits.join('\n')}\n` })
      if (h.status !== 0) errors.push(`扫描提交历史失败：${h.stderr}`)
      else {
        for (const raw of h.stdout.split('\0')) {
          const f = raw.replace(/^\n+|\n+$/g, '')
          if (f && isSecretPath(f) && !found.has(f)) found.set(f, new Set())
        }
      }
    }
  }
  const list = [...found].map(([p, refs]) => ({ path: p, refs: [...refs].sort(byString) })).sort((a, b) => byString(a.path, b.path))
  return { list, errors }
}

function secretsNote(list) {
  const shown = list.slice(0, SHOW_SECRETS).map((s) => {
    if (!s.refs.length) return `${s.path}（只在历史提交里）`
    const refs = s.refs.slice(0, 3).join('、')
    return `${s.path}（${refs}${s.refs.length > 3 ? ` 等 ${s.refs.length} 个引用` : ''}）`
  })
  const more = list.length > SHOW_SECRETS ? ` 等共 ${list.length} 个` : ''
  return `repo.bundle 带着已经进了 Git 对象的密钥类文件，备份没法把它们排除：${shown.join('、')}${more}。要让备份里没有它们，得先从 Git 历史和相关引用（含 refs/eng/wip/*、cp/* 标签）里清除，再重新备份；完整列表见 MANIFEST.secrets_in_git`
}

// ---------------------------------------------------------------------------
// backup create
// ---------------------------------------------------------------------------

/** 在 dir（临时目录）里生成备份的全部内容，返回 MANIFEST 里除 schema/id/created_at/project_id/label/sha256 之外的字段 */
function fillBackup(ctx, project, dir, parent, o) {
  const root = ctx.root
  const excluded = []
  const notes = []
  const repo = isRepo(root)
  let gitHead = null
  let secretsInGit = []
  if (repo) {
    const head = headOf(root)
    const anyRef = git(root, ['for-each-ref', '--count=1', '--format=%(refname)']).stdout.trim()
    if (head || anyRef) {
      // 决定 2：Git 的提交是备份里最要紧的部分，bundle 做不成就不算备份
      const bundle = path.join(dir, 'repo.bundle')
      const r = git(root, ['bundle', 'create', bundle, '--all'])
      if (r.status !== 0 || !fs.existsSync(bundle)) {
        throw fail('bundle_failed', `git bundle create 失败，备份没有做成：${r.stderr || `退出码 ${r.status}`}。先修好仓库（例如用 git fsck 查对象库）再重试`)
      }
      const heads = bundleHeads(bundle, root)
      if (!heads) throw fail('bundle_failed', '读不了刚生成的 repo.bundle 里的引用列表，备份没有做成')
      // git_head 取包里实际带着的 HEAD：未提交的工作也以它为基准，restore 检出的正是它
      gitHead = heads.find((h) => h.ref === 'HEAD')?.oid ?? null
      if (head && !gitHead) throw fail('bundle_failed', 'repo.bundle 里没有 HEAD，备份没有做成')
      const scan = secretsInBundle(root, heads)
      secretsInGit = scan.list
      if (secretsInGit.length) notes.push(secretsNote(secretsInGit))
      if (scan.errors.length) notes.push(`没能扫完 repo.bundle 里的密钥类文件（${scan.errors.join('；')}），不能保证包里没有密钥`)
      if (!head) notes.push('HEAD 还没有提交：repo.bundle 只带着其余的引用')
    } else notes.push('仓库还没有提交，没有生成 repo.bundle')
  } else notes.push('这里不是 Git 仓库，没有生成 repo.bundle')

  const main = packWithRetry(path.join(dir, 'worktree.tar.gz'), (out) => {
    const work = uncommittedWork(root, gitHead, excluded, relInside(root, parent))
    tarCreate(out, root, work.files)
    return work
  })
  if (repo) {
    const real = (x) => {
      try {
        return fs.realpathSync(x)
      } catch {
        return path.resolve(x)
      }
    }
    const others = worktrees(root).filter((w) => fs.existsSync(w.path) && real(w.path) !== real(root))
    others.forEach((w, i) => {
      fs.mkdirSync(path.join(dir, 'worktrees'), { recursive: true })
      const ex = []
      const base = headOf(w.path)
      let work
      try {
        work = packWithRetry(path.join(dir, 'worktrees', `${i + 1}.tar.gz`), (out) => {
          const got = uncommittedWork(w.path, base, ex, relInside(w.path, parent))
          tarCreate(out, w.path, got.files)
          return got
        })
      } catch (e) {
        // 一个坏掉的链接 worktree 不拦住整份备份，但如实写明它的未提交工作没进来
        notes.push(`worktree ${w.path} 的未提交工作没能收集：${e.message}`)
        work = { files: [], deleted: [], error: e.message }
        tarCreate(path.join(dir, 'worktrees', `${i + 1}.tar.gz`), w.path, [])
      }
      const info = { path: w.path, branch: w.branch, head: base ?? w.head, deleted: work.deleted, ...(work.error ? { error: work.error } : {}) }
      fs.writeFileSync(path.join(dir, 'worktrees', `${i + 1}.json`), JSON.stringify(info, null, 2))
      excluded.push(...ex.map((f) => `${w.path}:${f}`))
    })
  }

  // .eng 状态：别的命令可能正在原子写（临时文件写完就改名），原子写的临时文件不打进包
  packWithRetry(path.join(dir, 'eng-state.tar.gz'), (out) =>
    tarCreate(
      out,
      root,
      walk(ctx.p.eng, root).filter((f) => !ENG_TRANSIENT.test(f) && !ATOMIC_TMP.test(f)),
    ),
  )

  fs.mkdirSync(path.join(dir, 'db'), { recursive: true })
  const dumpCmd = project.backup?.db_dump_cmd
  if (dumpCmd && !o['no-db']) {
    const outFile = path.join(dir, 'db', 'database.dump')
    const r = spawnSync('sh', ['-c', dumpCmd], { cwd: root, encoding: 'utf8', env: { ...process.env, ENG_DB_DUMP_OUT: outFile }, timeout: 15 * 60 * 1000 })
    if (r.status !== 0 || !fs.existsSync(outFile)) {
      fs.rmSync(outFile, { force: true })
      fs.writeFileSync(
        path.join(dir, 'db', 'SKIPPED.txt'),
        `数据库导出失败（退出码 ${r.status}）：${(r.stderr || '').trim().split('\n').slice(-3).join(' / ')}\n沙盒里连不了本机数据库：需要带数据库的备份时，对 backup create 这条命令单独申请脱离沙盒。\n`,
      )
      notes.push('数据库导出失败，见 db/SKIPPED.txt')
    }
  } else fs.writeFileSync(path.join(dir, 'db', 'SKIPPED.txt'), dumpCmd ? '本次带了 --no-db，没有导出数据库。\n' : '没有配置数据库导出命令（project set --db-dump-cmd）。\n')

  const files = walk(dir).map((rel) => ({ path: rel, size: fs.statSync(path.join(dir, rel)).size, sha256: fileSha(path.join(dir, rel)) }))
  return { git_head: gitHead, files, excluded_secrets: [...new Set(excluded)].sort(), secrets_in_git: secretsInGit, deleted: main.deleted, notes }
}

/** <parent> 下还没被占用的备份 ID（正式目录或同名文件都算占用） */
function freeId(parent, stamp) {
  let id = `BK-${stamp}`
  for (let n = 2; fs.existsSync(path.join(parent, id)); n++) id = `BK-${stamp}-${n}`
  return id
}

export function backupCreate(ctx, o) {
  const project = readProject(ctx)
  if (!project) throw fail('project_missing', '还没有初始化')
  const dest = destOf(ctx, o, project)
  const ts = nowIso()
  const stamp = `${ts.slice(0, 10).replace(/-/g, '')}-${ts.slice(11, 19).replace(/:/g, '')}`
  const parent = path.join(dest, project.project_id)
  fs.mkdirSync(parent, { recursive: true })
  const cleaned = removeStaleTmp(parent)
  let id = freeId(parent, stamp)
  // 决定 3：先写临时子目录（名字不以 BK- 开头，不会被当成备份），MANIFEST 写好之后再原子改名
  const tmp = path.join(parent, `.tmp-${id}-${process.pid}`)
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(tmp)
  let dir
  let manifest
  try {
    const body = fillBackup(ctx, project, tmp, parent, o)
    if (cleaned.length) body.notes.push(`清理了超过 24 小时的半成品：${cleaned.join('、')}`)
    for (let attempt = 0; ; attempt++) {
      manifest = { schema: 1, id, created_at: ts, project_id: project.project_id, label: o.label && o.label !== true ? o.label : null, ...body }
      manifest.sha256 = sha256(canonical(manifest))
      fs.writeFileSync(path.join(tmp, 'MANIFEST.json'), pretty(manifest))
      dir = path.join(parent, id)
      try {
        fs.renameSync(tmp, dir)
        break
      } catch (e) {
        // 同一秒里另一个备份抢先用了这个 ID：换一个，清单里的 id 跟着改
        if (!['EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(e.code) || attempt >= 50) throw e
        id = freeId(parent, stamp)
      }
    }
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw e
  }
  const files = manifest.files
  const record = { id, dir, created_at: ts, label: manifest.label, git_head: manifest.git_head, size: files.reduce((n, f) => n + f.size, 0), has_db: files.some((f) => f.path === 'db/database.dump') }
  mutate(ctx, (_s, emit) => emit('backup.created', { record }))
  const keep = project.backup?.keep
  if (Number.isInteger(keep) && keep > 0) prune(ctx, parent, keep)
  return { backup: record, manifest }
}

// ---------------------------------------------------------------------------
// backup verify
// ---------------------------------------------------------------------------

/** deleted 里的路径是不是不安全：必须是项目内的相对路径，不能绝对、不能含 . 或 .. 段、不能指进 .git */
function unsafeRel(p) {
  if (typeof p !== 'string' || p === '' || /[\0\n]/.test(p) || path.isAbsolute(p) || path.posix.isAbsolute(p) || /^[A-Za-z]:/.test(p)) return true
  // 两种分隔符都当分隔符看，宁严勿松
  const segs = p.split(/[/\\]/)
  return segs.some((s) => s === '' || s === '.' || s === '..') || segs[0].toLowerCase() === '.git'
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
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, problems: [{ code: 'manifest_missing', detail: 'MANIFEST.json 的内容不是一个对象' }] }
  const { sha256: recorded, ...rest } = m
  if (recorded !== sha256(canonical(rest))) problems.push({ code: 'manifest_hash_mismatch', detail: '清单自身的哈希对不上' })
  const listed = new Set()
  for (const f of Array.isArray(m.files) ? m.files : []) {
    listed.add(f.path)
    const full = path.join(d, String(f.path))
    if (!path.resolve(full).startsWith(d + path.sep)) {
      problems.push({ code: 'file_path_invalid', detail: f.path })
      continue
    }
    if (!fs.existsSync(full)) {
      problems.push({ code: 'file_missing', detail: f.path })
      continue
    }
    if (fs.statSync(full).size !== f.size || fileSha(full) !== f.sha256) problems.push({ code: 'file_hash_mismatch', detail: f.path })
  }
  for (const rel of walk(d)) if (rel !== 'MANIFEST.json' && !listed.has(rel)) problems.push({ code: 'file_unlisted', detail: rel })
  // restore 会照 deleted 删除：里面的路径必须都是安全的相对路径，否则整份备份不可信
  if (m.deleted !== undefined && !Array.isArray(m.deleted)) problems.push({ code: 'deleted_path_invalid', detail: 'deleted 不是数组' })
  for (const p of Array.isArray(m.deleted) ? m.deleted : []) if (unsafeRel(p)) problems.push({ code: 'deleted_path_invalid', detail: String(p) })
  const bundle = path.join(d, 'repo.bundle')
  // 决定 2：有提交的 Git 仓库的备份必须带 repo.bundle，并通过 git bundle verify
  if (m.git_head && !fs.existsSync(bundle)) problems.push({ code: 'bundle_missing', detail: `清单记着 git_head ${String(m.git_head).slice(0, 12)}，备份里却没有 repo.bundle` })
  if (fs.existsSync(bundle)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-bundle-verify-'))
    try {
      spawnSync('git', ['init', '-q', '--bare', tmp], { encoding: 'utf8' })
      const r = spawnSync('git', ['bundle', 'verify', bundle], { cwd: tmp, encoding: 'utf8' })
      if (r.status !== 0) problems.push({ code: 'bundle_invalid', detail: (r.stderr || '').trim().split('\n').pop() })
      else if (m.git_head) {
        const heads = bundleHeads(bundle, tmp)
        if (!heads?.some((h) => h.oid === m.git_head)) problems.push({ code: 'bundle_head_missing', detail: `repo.bundle 里没有清单记着的 git_head ${String(m.git_head).slice(0, 12)}` })
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  return { ok: problems.length === 0, problems, id: m.id, files: (Array.isArray(m.files) ? m.files : []).length }
}

// ---------------------------------------------------------------------------
// backup restore
// ---------------------------------------------------------------------------

/** 恢复目标：先拦住落在原项目目录之内（L21）或备份目录之内的，再交给 assertFreshTarget 做其余检查 */
function restoreTarget(ctx, backupDir, to) {
  if (!to || to === true) throw usage('缺少必填选项 --to')
  if (isWithin(to, ctx.root)) {
    throw conflict('unsafe_target', `--to 落在原项目目录 ${ctx.root} 之内（子目录、经符号链接或 .. 写成的路径都算）：backup restore 绝不写原项目目录，请恢复到项目之外的新目录`)
  }
  if (isWithin(to, backupDir)) throw conflict('unsafe_target', '--to 不能落在备份目录之内（会弄脏这份备份）')
  return assertFreshTarget(ctx, to)
}

/** 删掉目标目录里的一个文件：只在 target 之内、绝不穿过符号链接、不删目录；删完把空了的上级目录也删掉。返回是否删了 */
function removeInside(target, rel) {
  if (unsafeRel(rel)) return false
  const parts = rel.split('/')
  let cur = target
  for (const seg of parts.slice(0, -1)) {
    cur = path.join(cur, seg)
    let st
    try {
      st = fs.lstatSync(cur)
    } catch {
      return false
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return false
  }
  const file = path.join(cur, parts[parts.length - 1])
  if (!path.resolve(file).startsWith(target + path.sep)) return false
  let st
  try {
    st = fs.lstatSync(file)
  } catch {
    return false
  }
  if (st.isDirectory()) return false
  fs.unlinkSync(file)
  for (let up = path.dirname(file); up !== target && up.startsWith(target + path.sep); up = path.dirname(up)) {
    try {
      fs.rmdirSync(up)
    } catch {
      break
    }
  }
  return true
}

export function backupRestore(ctx, dir, o) {
  if (!dir) throw usage('用法：backup restore <目录> --to <新目录>')
  const d = path.resolve(dir)
  const target = restoreTarget(ctx, d, o.to)
  const v = backupVerify(ctx, d)
  if (!v.ok) throw new EngError('backup_invalid', `备份校验未通过，拒绝恢复：${v.problems.map((p) => `${p.code}(${p.detail})`).slice(0, 5).join('、')}`, 5)
  const m = JSON.parse(fs.readFileSync(path.join(d, 'MANIFEST.json'), 'utf8'))
  const existed = fs.existsSync(target)
  fs.mkdirSync(target, { recursive: true })
  const bundle = path.join(d, 'repo.bundle')
  let gitHead = null
  let removed = 0
  try {
    if (fs.existsSync(bundle)) {
      const c = spawnSync('git', ['clone', '-q', bundle, target], { encoding: 'utf8' })
      if (c.status !== 0) throw fail('git_failed', `从备份克隆失败：${(c.stderr || '').trim()}`)
      const f = git(target, ['fetch', '-q', 'origin', '+refs/eng/*:refs/eng/*', '+refs/tags/*:refs/tags/*', '+refs/heads/*:refs/remotes/origin/*'])
      if (f.status !== 0) throw fail('git_failed', `从备份取回引用失败：${f.stderr}`)
      // 把备份时的本地分支都还原出来（克隆只会建出当前分支）
      const heads = git(target, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/'])
      for (const ref of heads.stdout.split('\n').filter(Boolean)) {
        const name = ref.replace(/^origin\//, '')
        if (name === 'HEAD' || !name) continue
        if (!git(target, ['rev-parse', '-q', '--verify', `refs/heads/${name}`]).stdout.trim()) git(target, ['branch', '-q', name, ref])
      }
      gitHead = headOf(target)
      // 未提交的工作是以 git_head 为基准记下的：检出的必须正是它
      if (m.git_head && gitHead !== m.git_head) {
        const co = git(target, ['checkout', '-q', '--detach', m.git_head])
        if (co.status !== 0) throw fail('git_failed', `检出备份时的 HEAD ${String(m.git_head).slice(0, 12)} 失败：${co.stderr}`)
        gitHead = headOf(target)
      }
    }
    // 先照 deleted 删除（此时目标里只有 HEAD 检出的文件），再解开未提交的工作
    for (const rel of Array.isArray(m.deleted) ? m.deleted : []) if (removeInside(target, rel)) removed++
    for (const f of ['worktree.tar.gz', 'eng-state.tar.gz']) if (fs.existsSync(path.join(d, f))) tarExtract(path.join(d, f), target)
  } catch (e) {
    // 不留下半个恢复出来的项目：目标是这次新建的就整个删掉，原来是空目录就清空
    try {
      if (existed) for (const n of fs.readdirSync(target)) fs.rmSync(path.join(target, n), { recursive: true, force: true })
      else fs.rmSync(target, { recursive: true, force: true })
    } catch {}
    throw e
  }
  const vr = verify(makeCtx({ root: target }))
  return { restored_to: target, git_head: gitHead, verify_ok: vr.ok, problems: vr.problems, has_db_dump: fs.existsSync(path.join(d, 'db', 'database.dump')), deleted_applied: removed }
}

// ---------------------------------------------------------------------------
// prune / list（决定 3）
// ---------------------------------------------------------------------------

/** 正式备份目录的 MANIFEST 有什么问题；没问题返回 null。只看清单本身（读得出、自身哈希对、id 与目录名一致），不重算各文件的哈希 */
function manifestProblem(dir, id) {
  let st
  try {
    st = fs.lstatSync(dir)
  } catch (e) {
    return `读不了：${e.code ?? e.message}`
  }
  if (!st.isDirectory()) return '不是目录'
  let m
  try {
    m = JSON.parse(fs.readFileSync(path.join(dir, 'MANIFEST.json'), 'utf8'))
  } catch (e) {
    return e.code === 'ENOENT' ? '没有 MANIFEST.json（中途失败留下的半成品）' : `MANIFEST.json 读不出来：${e.message}`
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'MANIFEST.json 不是一个对象'
  const { sha256: recorded, ...rest } = m
  if (recorded !== sha256(canonical(rest))) return 'MANIFEST.json 自身的哈希对不上'
  if (m.id !== id) return `MANIFEST.json 里的 id（${m.id}）与目录名不一致`
  return null
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/** 分拣 <parent> 下的目录：有效的正式备份、坏的正式备份目录、半成品（临时目录） */
function scanBackups(parent) {
  const valid = []
  const invalid = []
  const incomplete = []
  let names = []
  try {
    names = fs.readdirSync(parent).sort()
  } catch {}
  for (const n of names) {
    const full = path.join(parent, n)
    if (BK_RE.test(n)) {
      const why = manifestProblem(full, n)
      if (why) invalid.push({ id: n, dir: full, reason: why })
      else valid.push(n)
      continue
    }
    if (!n.startsWith('.tmp-')) continue
    const t = TMP_RE.exec(n)
    const item = { name: n, dir: full, started_at: null, pid: null, stale: false }
    if (t) {
      const [, , ymd, hms, pid] = t
      const at = Date.parse(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T${hms.slice(0, 2)}:${hms.slice(2, 4)}:${hms.slice(4, 6)}Z`)
      item.started_at = Number.isNaN(at) ? null : new Date(at).toISOString()
      item.pid = Number(pid)
      // 名字里的时间与 created_at 用同一个时钟（ENG_NOW 能覆盖）；创建它的进程还在就绝不动
      item.stale = !Number.isNaN(at) && nowMs() - at > STALE_TMP_MS && !pidAlive(item.pid)
    }
    incomplete.push(item)
  }
  return { valid, invalid, incomplete }
}

/** 删掉超过 24 小时、创建它的进程也已不在的半成品，返回删掉的名字 */
function removeStaleTmp(parent) {
  const out = []
  for (const t of scanBackups(parent).incomplete) {
    if (!t.stale) continue
    fs.rmSync(t.dir, { recursive: true, force: true })
    out.push(t.name)
  }
  return out
}

function prune(ctx, parent, keep) {
  const { valid, invalid, incomplete } = scanBackups(parent)
  // 只计有有效 MANIFEST 的正式备份；坏目录与半成品不占名额，坏目录也不删（可能还要人工抢救）
  const drop = valid.slice(0, Math.max(0, valid.length - keep))
  for (const n of drop) fs.rmSync(path.join(parent, n), { recursive: true, force: true })
  const incompleteRemoved = []
  for (const t of incomplete) {
    if (!t.stale) continue
    fs.rmSync(t.dir, { recursive: true, force: true })
    incompleteRemoved.push(t.name)
  }
  if (drop.length) mutate(ctx, (_s, emit) => emit('backup.pruned', { ids: drop }))
  return {
    kept: valid.length - drop.length,
    removed: drop,
    invalid: invalid.map(({ id, reason }) => ({ id, reason })),
    incomplete: incomplete.filter((t) => !t.stale).map(({ name, started_at, pid }) => ({ name, started_at, pid })),
    incomplete_removed: incompleteRemoved,
  }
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
  const { valid, invalid, incomplete } = scanBackups(parent)
  const recs = Object.values(state.backups)
    .sort((a, b) => byString(a.id, b.id))
    .map((b) => ({ ...b, exists: fs.existsSync(b.dir) }))
  return {
    dest: parent,
    backups: recs,
    on_disk: [...valid, ...invalid.map((x) => x.id)].sort(byString),
    invalid: invalid.map(({ id, reason }) => ({ id, reason })),
    incomplete: incomplete.map(({ name, started_at, pid, stale }) => ({ name, started_at, pid, stale })),
  }
}
