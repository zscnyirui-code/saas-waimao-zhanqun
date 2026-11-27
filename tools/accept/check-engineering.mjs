#!/usr/bin/env node
// 检查工程底座的配置是否自洽：恢复技能、会话 Hooks、Preview 启动配置。
//   node tools/accept/check-engineering.mjs [skills] [hooks] [launch]   不带参数则全查
// 退出码：0 自洽；1 有问题（逐条列出）。
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const want = process.argv.slice(2)
const on = (k) => want.length === 0 || want.includes(k)
const problems = []
const ok = []
const bad = (m) => problems.push(m)

const ENG_COMMANDS = new Set([
  'init', 'project', 'status', 'render', 'verify', 'repair', 'audit', 'recover', 'task', 'next', 'agent', 'test', 'req', 'blocker',
  'checkpoint', 'backup', 'env', 'db', 'figma', 'session',
])

if (on('skills')) {
  const required = ['project-bootstrap', 'project-recovery', 'checkpoint', 'task-continuation', 'agent-recovery', 'environment-recovery', 'database-recovery', 'figma-state-recovery']
  for (const name of required) {
    const file = path.join(ROOT, '.claude', 'skills', name, 'SKILL.md')
    if (!fs.existsSync(file)) { bad(`技能缺失：${name}`); continue }
    const text = fs.readFileSync(file, 'utf8')
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(text)
    if (!fm) { bad(`${name}：没有前置元数据`); continue }
    if (!new RegExp(`^name:\\s*${name}\\s*$`, 'm').test(fm[1])) bad(`${name}：name 与目录名不一致`)
    const desc = /^description:\s*(.+)$/m.exec(fm[1])
    if (!desc || desc[1].trim().length < 20) bad(`${name}：description 缺失或太短，模型无法据此判断何时使用`)
    // 技能里引用的 eng 子命令必须真实存在
    for (const m of text.matchAll(/node tools\/eng\/cli\.mjs\s+([a-z]+)/g)) {
      if (!ENG_COMMANDS.has(m[1])) bad(`${name}：引用了不存在的命令 eng ${m[1]}`)
    }
    // 技能里引用的仓库内脚本与文档必须存在
    for (const m of text.matchAll(/`((?:tools|packages|docs|\.claude)\/[^`\s]+?\.(?:mjs|ts|md|json|sql))`/g)) {
      if (/[<>*]/.test(m[1])) continue // 带占位符或通配符的不是具体路径
      if (!fs.existsSync(path.join(ROOT, m[1]))) bad(`${name}：引用的文件不存在 ${m[1]}`)
    }
  }
  ok.push(`技能：检查了 ${required.length} 个`)
}

// ---------------------------------------------------------------- 会话 Hooks
//
// 不在项目本身上执行 Hook（#14 #27 L6）。以前以项目根目录真跑每条命令：自动保存的三条命令自带
// “>/dev/null 2>&1 || true”，坏了也是退出码 0，检查拦不住；每跑一次还可能往项目的 .eng 写一个
// trigger=pre_compact 的假检查点。现在每条命令都在临时目录里的一次性最小项目上执行（复制命令用到的脚本目录，
// git init，再用 eng init 建出工程状态），命令里的 --root 与 CLAUDE_PROJECT_DIR 都指向它，
// 去掉末尾吞输出、吞退出码的部分再判定：
//   - 退出码必须为 0，且不超过 Hook 配置的超时；
//   - SessionStart：输出里有“[工程状态]”提示，3 秒内返回，只读（临时项目的 .eng 一字不变）；
//     事件日志损坏时同样退出 0、只读（ENG-04：会话启动 Hook 只读且不失败）；
//   - PreCompact、Stop、SessionEnd 都要有保存检查点的命令（checkpoint save 或 session end）。保存类命令在
//     还没有检查点的新项目上执行，必须写出一个检查点；checkpoint save 紧接着再执行一次（什么都没变），必须报告
//     “没有变化”、不写新检查点——命令要带 --if-changed，拼错了也会被这一步拦下
//     （总控决定 1：checkpoint save 类命令要有预期结果：写了检查点或报告没有变化）；
//   - 命令里写死了项目绝对路径的不执行（执行就会改到项目本身），直接报问题。
// 项目本身的 .eng 与 Git 不读不写，检查用的临时目录最后删掉。

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreCompact', 'Stop', 'SessionEnd']
/** 这几个事件必须有保存检查点的命令（ENG-04：压缩前与结束时自动检查点） */
const SAVE_EVENTS = new Set(['PreCompact', 'Stop', 'SessionEnd'])
const SESSION_START_MAX_MS = 3000
/** 往临时项目复制代码目录时不带的子目录 */
const COPY_SKIP = new Set(['node_modules', '.git', 'tests', '__tests__'])
const sandboxes = []

/** 去掉命令末尾吞输出、吞退出码的部分（|| true、; true、>/dev/null、2>&1、>>日志文件……），返回剩下的命令 */
function stripHookTail(cmd) {
  let s = String(cmd).trim()
  for (;;) {
    const next = s
      .replace(/\s*(?:\|\||;)\s*(?:true|:|exit\s+0)\s*$/, '')
      .replace(/\s*(?:\d*|&)>>?\s*(?:"[^"]*"|'[^']*'|[^\s"'|&;<>]+)\s*$/, '')
      .replace(/\s*\d*>&\s*\d+\s*$/, '')
    if (next === s) return s
    s = next
  }
}

/** 命令里经 CLAUDE_PROJECT_DIR 引用的项目内路径（相对项目根） */
function projectRefs(cmd) {
  const out = new Set()
  for (const m of String(cmd).matchAll(/\$\{?CLAUDE_PROJECT_DIR(?::?[-=+?][^}]*)?\}?"?\/([^\s"'`;|&<>()]+)/g)) out.add(m[1])
  return [...out]
}

const isSaveCommand = (cmd) => /\bcheckpoint\s+save\b/.test(cmd) || /\bsession\s+end\b/.test(cmd)
const lastLines = (text, n = 3) =>
  String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.includes('failed to copy trust settings'))
    .slice(-n)
    .join(' | ')
const outputHint = (r) => `输出：${lastLines(`${r.stdout}\n${r.stderr}`) || '无'}`

/** 一棵目录树的内容签名：相对路径 → 内容哈希（目录记为 dir） */
function treeSig(dir) {
  const out = new Map()
  const walk = (d, rel) => {
    let ents
    try {
      ents = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name
      const full = path.join(d, e.name)
      if (e.isDirectory()) {
        out.set(r, 'dir')
        walk(full, r)
      } else if (e.isFile()) out.set(r, crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'))
      else out.set(r, 'other')
    }
  }
  walk(dir, '')
  return out
}
/** 两份签名的差异（新增、删除、改动的路径），没有差异时返回空串 */
function sigDiff(a, b) {
  const changes = []
  for (const [k, v] of b) {
    if (!a.has(k)) changes.push(`新增 ${k}`)
    else if (a.get(k) !== v) changes.push(`改动 ${k}`)
  }
  for (const k of a.keys()) {
    if (!b.has(k)) changes.push(`删除 ${k}`)
  }
  return changes.slice(0, 6).join('、') + (changes.length > 6 ? ` 等 ${changes.length} 处` : '')
}

/** 在临时目录里建一个一次性的最小项目：复制命令用到的脚本目录，git init，eng init */
function makeHookSandbox(refs) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'eng-hookcheck-'))
  sandboxes.push(base)
  const proj = path.join(base, 'proj')
  fs.mkdirSync(proj)
  for (const rel of new Set(['tools/eng/cli.mjs', ...refs])) {
    const norm = path.posix.normalize(rel)
    if (norm.startsWith('../') || path.posix.isAbsolute(norm)) continue
    const first = norm.split('/')[0]
    if (first === '.eng' || first === '.git') continue // 工程状态与 Git 不复制：临时项目有自己的
    const dir = path.posix.dirname(norm)
    const sub = dir === '.' ? norm : dir
    const from = path.join(ROOT, sub)
    if (!fs.existsSync(from)) continue // 引用的路径不存在：照原样执行，让命令自己报错
    fs.cpSync(from, path.join(proj, sub), { recursive: true, filter: (src) => src === from || !COPY_SKIP.has(path.basename(src)) })
  }
  const env = { ...process.env, CLAUDE_PROJECT_DIR: proj, ENG_ROOT: proj, GIT_CEILING_DIRECTORIES: base }
  // git init 失败不要紧：检查点照样能写，只是不带 Git 信息
  spawnSync('git', ['init', '-q'], { cwd: proj, env, encoding: 'utf8', timeout: 30_000 })
  const cli = path.join(proj, 'tools', 'eng', 'cli.mjs')
  const init = ['init', '--project-id', 'hook-check', '--name', 'Hook 检查用的临时项目', '--baseline-version', 'V0', '--arch-version', 'A0', '--root', proj, '--json']
  const r = spawnSync(process.execPath, [cli, ...init], { cwd: proj, env, encoding: 'utf8', timeout: 60_000 })
  if (r.error || r.status !== 0) return { error: `在临时目录里建检查用的项目失败（eng init 退出码 ${r.status ?? '无'}）：${lastLines(r.stderr || r.stdout) || r.error?.message || '没有输出'}` }
  return { base, proj, env, eng: path.join(proj, '.eng') }
}

function runHook(sb, ev, cmd, timeoutSec) {
  const t0 = Date.now()
  const r = spawnSync('sh', ['-c', cmd], {
    cwd: sb.proj,
    env: sb.env,
    input: JSON.stringify({ session_id: 'hook-check', hook_event_name: ev, cwd: sb.proj }),
    encoding: 'utf8',
    timeout: timeoutSec * 1000,
    killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024 * 1024,
  })
  return { status: r.status, signal: r.signal, error: r.error, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ms: Date.now() - t0 }
}

/** 执行失败的说明；成功（退出码 0、没超时）时返回 null */
function runFailure(r, timeoutSec) {
  if (r.error) return r.error.code === 'ETIMEDOUT' ? `超过 Hook 配置的 ${timeoutSec} 秒仍未结束` : `执行不了：${r.error.message}`
  if (r.status !== 0) return `退出码 ${r.status ?? `无（信号 ${r.signal}）`}：${lastLines(r.stderr || r.stdout) || '没有输出'}`
  return null
}

const listCheckpoints = (sb) => {
  try {
    return fs
      .readdirSync(path.join(sb.eng, 'checkpoints'))
      .filter((f) => /^CP-\d+\.json$/.test(f))
      .map((f) => f.replace(/\.json$/, ''))
      .sort()
  } catch {
    return []
  }
}
const reportsNoChange = (r) => /没有变化|"skipped"\s*:\s*true/.test(r.stdout)

/** 检查一条 Hook 命令，返回 {status: 输出里有工程状态提示, save: 是保存检查点的命令} */
function checkHook(ev, h) {
  const info = { status: false, save: false }
  if (typeof h.command !== 'string' || !h.command.trim()) {
    bad(`${ev}：有一条命令 Hook 没有写 command`)
    return info
  }
  const cmd = stripHookTail(h.command)
  const timeoutSec = Number.isFinite(h.timeout) && h.timeout > 0 ? h.timeout : 60
  info.save = isSaveCommand(cmd)
  const roots = new Set([ROOT])
  try {
    roots.add(fs.realpathSync(ROOT))
  } catch {}
  if ([...roots].some((r) => cmd.includes(r))) {
    bad(`${ev}：命令里写死了项目的绝对路径（应当写 \${CLAUDE_PROJECT_DIR}）；为免改到项目本身，检查不执行它`)
    return info
  }
  const sb = makeHookSandbox(projectRefs(cmd))
  if (sb.error) {
    bad(`${ev}：${sb.error}`)
    return info
  }

  if (ev === 'SessionStart') {
    const sig0 = treeSig(sb.eng)
    const r = runHook(sb, ev, cmd, timeoutSec)
    const f = runFailure(r, timeoutSec)
    if (f) {
      bad(`${ev}：去掉末尾吞退出码的部分后执行，${f}`)
      return info
    }
    info.status = /\[工程状态\]/.test(r.stdout)
    if (r.ms > SESSION_START_MAX_MS) bad(`${ev}：耗时 ${r.ms} 毫秒，太慢（上限 ${SESSION_START_MAX_MS} 毫秒）`)
    const d0 = sigDiff(sig0, treeSig(sb.eng))
    if (d0) bad(`${ev}：会话启动 Hook 必须只读，却改动了 .eng：${d0}`)
    // .eng 损坏时也不能失败、不能写
    fs.appendFileSync(path.join(sb.eng, 'events.jsonl'), '{"seq": 这一行是 Hook 检查故意写坏的\n')
    const sig1 = treeSig(sb.eng)
    const rb = runHook(sb, ev, cmd, timeoutSec)
    const fb = runFailure(rb, timeoutSec)
    if (fb) bad(`${ev}：事件日志损坏时${fb}（会话启动 Hook 不能失败）`)
    else if (info.status && !/\[工程状态\]/.test(rb.stdout)) bad(`${ev}：事件日志损坏时输出里没有工程状态提示`)
    const d1 = sigDiff(sig1, treeSig(sb.eng))
    if (d1) bad(`${ev}：事件日志损坏时会话启动 Hook 改动了 .eng：${d1}（必须只读）`)
    return info
  }

  if (!info.save) {
    const f = runFailure(runHook(sb, ev, cmd, timeoutSec), timeoutSec)
    if (f) bad(`${ev}：去掉末尾吞退出码的部分后执行，${f}`)
    return info
  }

  // 保存检查点的命令：新项目里还没有检查点，第一次执行必须写出一个
  const before = listCheckpoints(sb)
  const r1 = runHook(sb, ev, cmd, timeoutSec)
  const f1 = runFailure(r1, timeoutSec)
  if (f1) {
    bad(`${ev}：去掉末尾吞退出码的部分后执行，${f1}`)
    return info
  }
  const added = listCheckpoints(sb).filter((f) => !before.includes(f))
  if (added.length !== 1) {
    const what = added.length > 1 ? `一次写了 ${added.length} 个检查点` : reportsNoChange(r1) ? '在还没有任何检查点的新项目上报告“没有变化”，没有写出检查点' : '既没写检查点、也没报告“没有变化”'
    bad(`${ev}：保存检查点的命令退出码 0，但${what}（${outputHint(r1)}）`)
    return info
  }
  if (/\bcheckpoint\s+save\b/.test(cmd)) {
    // 自动保存每个回合、每次压缩都会触发：什么都没变时紧接着再触发一次，必须报告“没有变化”，不写新检查点。
    // 这也拦得住把 --if-changed 拼错的命令（eng 不认识的选项照样执行，会每次都写一个检查点）。
    // session end 按规格每次都做一个检查点，不在此列。
    const hint = /--if-changed\b/.test(cmd) ? '' : '（自动保存的 checkpoint save 要带 --if-changed）'
    const r2 = runHook(sb, ev, cmd, timeoutSec)
    const f2 = runFailure(r2, timeoutSec)
    if (f2) bad(`${ev}：第二次执行时${f2}`)
    else {
      const again = listCheckpoints(sb).filter((f) => !before.includes(f) && !added.includes(f))
      if (again.length) bad(`${ev}：什么都没变，紧接着再触发一次又写了检查点 ${again.join('、')}${hint}`)
      else if (!reportsNoChange(r2)) bad(`${ev}：什么都没变时再触发一次，既没写检查点、也没报告“没有变化”${hint}（${outputHint(r2)}）`)
    }
  }
  return info
}

if (on('hooks')) {
  const file = path.join(ROOT, '.claude', 'settings.json')
  let cfg = null
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { bad(`.claude/settings.json 读不了或不是合法 JSON：${e.message}`) }
  if (cfg) {
    const before = problems.length
    let count = 0
    try {
      for (const ev of HOOK_EVENTS) {
        const hooks = (cfg.hooks?.[ev] || []).flatMap((g) => g.hooks || []).filter((h) => h.type === 'command')
        if (!hooks.length) { bad(`Hook 缺失：${ev}`); continue }
        const evBefore = problems.length
        const infos = hooks.map((h) => {
          try {
            return checkHook(ev, h)
          } catch (e) {
            bad(`${ev}：检查这条 Hook 时出错：${e.message}`)
            return { status: false, save: isSaveCommand(String(h.command ?? '')) }
          }
        })
        count += hooks.length
        // 命令本身执行失败时已经报过了，这里只报“都能执行，但没有一条给出工程状态提示”
        if (ev === 'SessionStart' && !infos.some((x) => x.status) && problems.length === evBefore) bad('SessionStart：输出里没有工程状态提示')
        if (SAVE_EVENTS.has(ev) && !infos.some((x) => x.save)) bad(`${ev}：没有保存检查点的命令（checkpoint save 或 session end）`)
      }
    } finally {
      for (const d of sandboxes) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
    if (problems.length === before) ok.push(`Hooks：${count} 条命令都在临时项目里按预期执行（项目本身的 .eng 没有被碰）`)
  }
}

if (on('launch')) {
  const file = path.join(ROOT, '.claude', 'launch.json')
  try {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
    const stack = (cfg.configurations || []).find((c) => c.name === 'stack')
    if (!stack) bad('launch.json 里没有 stack 配置')
    else {
      const script = (stack.runtimeArgs || []).find((a) => a.endsWith('.mjs'))
      if (!script || !fs.existsSync(path.join(ROOT, script))) bad(`stack 指向的脚本不存在：${script}`)
      const chk = spawnSync(process.execPath, ['--check', path.join(ROOT, script || '')], { encoding: 'utf8' })
      if (chk.status !== 0) bad('stack 脚本有语法错误')
    }
    ok.push('Preview 启动配置：stack 可用')
  } catch (e) {
    bad(`.claude/launch.json 读不了：${e.message}`)
  }
}

for (const o of ok) process.stdout.write(`通过 · ${o}\n`)
for (const p of problems) process.stdout.write(`问题 · ${p}\n`)
process.stdout.write(problems.length ? `共 ${problems.length} 个问题\n` : '工程底座配置自洽\n')
process.exit(problems.length ? 1 : 0)
