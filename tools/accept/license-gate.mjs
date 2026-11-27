#!/usr/bin/env node
// 许可闸门（J5-02）。检查每个安装进来的依赖，以及组件清单里的每个自托管系统：
//   直接可用：MIT、Apache-2.0、BSD、ISC、MPL-2.0 这类宽松或弱传染的许可
//   有条件：  AGPL、GPL、LGPL 等——必须在豁免清单里写明怎么用（只经网络接口调用、改动公开在哪里），否则不过
//   禁用：    带“不得多租户”“只限内部使用”“不得对外托管”这类条款的（SSPL、BUSL、Elastic、Sustainable Use、Commons Clause、PolyForm……），
//             以及没有声明许可或声明为专有的。禁用的不能豁免。
// SPDX 表达式里 WITH 后面只认已知的放宽例外（LLVM-exception、Classpath-exception-2.0、GCC-exception-3.1 等），
// 按主许可算；WITH Commons-Clause 之类的限制性附加条款判禁用；认不出来的例外判“认不出来”（要核对后加清单或豁免）。
// 本工作区自己的包（项目里、node_modules 之外，匹配 pnpm-workspace.yaml 的目录）不过闸门；已安装的第三方包即使写了
// private:true 也照常检查。license 字段的旧写法（对象、数组、licenses 数组）都认。
//
//   node tools/accept/license-gate.mjs [--root <目录>] [--json] [--sbom <输出文件>]
// 退出码：0 通过，5 有不合规的，2 用法错误。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const ALLOWED = new Set([
  'MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BSD-3-Clause-Clear', '0BSD', 'ISC', 'MPL-2.0',
  'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Zlib', 'Python-2.0', 'PostgreSQL', 'Unicode-3.0', 'Unicode-DFS-2016',
  'CC-BY-4.0', 'CC-BY-3.0', 'W3C', 'WTFPL',
])
const CONDITIONAL = [/^AGPL-/, /^GPL-/, /^LGPL-/, /^EPL-/, /^CDDL-/, /^EUPL-/, /^OSL-/, /^CC-BY-SA-/]
const FORBIDDEN = [/^SSPL/i, /^BUSL/i, /^BSL-1\.1$/i, /Elastic/i, /Sustainable.Use/i, /Commons.Clause/i, /^PolyForm/i, /^CC-BY-NC/i, /^UNLICENSED$/i, /^SEE LICEN[CS]E/i, /proprietary/i]
/**
 * SPDX 表达式里 WITH 后面认得的例外：都是在主许可之上额外给的许可（放宽），按主许可算（第一轮审查 L9）。
 * 不在这里的不当成放宽：Commons-Clause 这类限制性附加条款按上面的禁用清单判禁用、不可豁免；认不出来的判“认不出来”。
 * 清单取自 SPDX 例外列表里常见的几项，遇到新的核对原文后再加。
 */
const KNOWN_EXCEPTIONS = new Set(
  [
    'LLVM-exception', 'Classpath-exception-2.0', 'GCC-exception-2.0', 'GCC-exception-3.1', 'Autoconf-exception-2.0', 'Autoconf-exception-3.0',
    'Bison-exception-2.2', 'Font-exception-2.0', 'Libtool-exception', 'Linux-syscall-note', 'LZMA-exception', 'OCaml-LGPL-linking-exception',
    'openvpn-openssl-exception', 'Qt-GPL-exception-1.0', 'Qt-LGPL-exception-1.1', 'WxWindows-exception-3.1', 'Swift-exception', 'eCos-exception-2.0',
    'FLTK-exception', 'freertos-exception-2.0', 'GPL-3.0-linking-exception', 'GPL-3.0-linking-source-exception', 'GPL-CC-1.0',
    'LGPL-3.0-linking-exception', 'Universal-FOSS-exception-1.0', 'u-boot-exception-2.0', 'mif-exception', 'Bootloader-exception',
    'erlang-otp-linking-exception', 'GStreamer-exception-2005', 'GStreamer-exception-2008', 'KiCad-libraries-exception', 'SHL-2.0', 'SHL-2.1',
  ].map((s) => s.toLowerCase()),
)

/** 主许可加上 WITH 例外之后的类别 */
function withException(kind, exception) {
  const ex = exception.trim()
  if (!ex) return worst(kind, 'unknown')
  if (FORBIDDEN.some((re) => re.test(ex))) return 'forbidden' // Commons Clause 之类：限制性附加条款
  if (KNOWN_EXCEPTIONS.has(ex.toLowerCase())) return kind
  return worst(kind, 'unknown')
}

/** 一个许可标识的类别 */
function classifyId(id) {
  const s = id.trim()
  if (FORBIDDEN.some((re) => re.test(s))) return 'forbidden'
  if (ALLOWED.has(s) || ALLOWED.has(s.replace(/\+$/, '')) || ALLOWED.has(s.replace(/-only$|-or-later$/, ''))) return 'allowed'
  if (CONDITIONAL.some((re) => re.test(s))) return 'conditional'
  return 'unknown'
}

const RANK = { allowed: 0, conditional: 1, unknown: 2, forbidden: 3 }
const worst = (a, b) => (RANK[a] >= RANK[b] ? a : b)
const best = (a, b) => (RANK[a] <= RANK[b] ? a : b)

/**
 * SPDX 表达式的类别：OR 取对我们最有利的那一支（可以任选其一），AND 取最不利的（都得满足）。
 * 支持括号和 WITH 例外：认得的放宽例外按主许可算；Commons Clause 之类的限制性附加条款判禁用；认不出来的例外判“认不出来”。
 * 解析不完的表达式（多出来的词、错位的括号）至少判“认不出来”。
 */
export function classify(expression) {
  if (typeof expression !== 'string' || expression.trim() === '') return 'forbidden'
  const tokens = expression.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').trim().split(/\s+/)
  const OPS = ['AND', 'OR', 'WITH', '(', ')']
  let i = 0
  const primary = () => {
    if (tokens[i] === '(') {
      i++
      const v = orExpr()
      if (tokens[i] === ')') i++
      return v
    }
    // 没有用 SPDX 运算符连接的多个词（如 “SEE LICENSE IN x”“Sustainable Use License”）：把连续的词并成一个标识
    const words = []
    while (i < tokens.length && !OPS.includes(tokens[i])) words.push(tokens[i++])
    let kind = classifyId(words.join(' '))
    if (tokens[i] === 'WITH') {
      i++
      const ex = []
      while (i < tokens.length && !OPS.includes(tokens[i])) ex.push(tokens[i++])
      kind = withException(kind, ex.join(' '))
    }
    return kind
  }
  const andExpr = () => {
    let v = primary()
    while (tokens[i] === 'AND') {
      i++
      v = worst(v, primary())
    }
    return v
  }
  function orExpr() {
    let v = andExpr()
    while (tokens[i] === 'OR') {
      i++
      v = best(v, andExpr())
    }
    return v
  }
  const v = orExpr()
  return i < tokens.length ? worst(v, 'unknown') : v
}

/**
 * package.json 里声明的许可。除了 SPDX 字符串，也认旧写法（第一轮审查 L23）：
 * license 为对象 {type}、license 为数组、licenses 数组（元素是字符串或 {type}）；多项之间按“任选其一”（OR）。
 */
function licenseOf(pkg) {
  const one = (l) => (typeof l === 'string' ? l.trim() : l && typeof l === 'object' && typeof l.type === 'string' ? l.type.trim() : '')
  const list = (arr) => arr.map(one).filter(Boolean)
  const wrap = (s) => (/\s(?:AND|WITH)\s/.test(s) ? `(${s})` : s)
  if (typeof pkg.license === 'string') return pkg.license
  if (Array.isArray(pkg.license)) return list(pkg.license).map(wrap).join(' OR ')
  if (pkg.license && typeof pkg.license === 'object') return one(pkg.license)
  if (Array.isArray(pkg.licenses)) return list(pkg.licenses).map(wrap).join(' OR ')
  return ''
}

const safeReal = (p) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return null
  }
}

/** pnpm-workspace.yaml 里 packages 列表的路径模式（不读这个文件就返回 null） */
function workspaceGlobs(root) {
  let text
  try {
    text = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8')
  } catch {
    return null
  }
  const out = []
  let inList = false
  for (const line of text.split('\n')) {
    if (/^packages\s*:/.test(line)) {
      inList = true
      const inline = /\[(.*)\]/.exec(line)
      if (inline) out.push(...inline[1].split(',').map((s) => s.trim()))
      continue
    }
    if (!inList) continue
    const m = /^\s*-\s*(.+?)\s*$/.exec(line)
    if (m) out.push(m[1])
    else if (/^\S/.test(line)) inList = false
  }
  return out.map((g) => g.replace(/^['"]|['"]$/g, '').replace(/^\.\//, '')).filter(Boolean)
}
const globToRe = (g) =>
  new RegExp(
    `^${g
      .replace(/\/+$/, '')
      .split('**')
      .map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
      .join('.*')}$`,
  )

/**
 * 判断一个包目录是不是本工作区自己的包（第一轮审查 L23：按路径判断，不按 private 字段）：
 * 解析符号链接后落在项目里、又不在任何 node_modules 下，并且是项目根或匹配 pnpm-workspace.yaml 的 packages 模式
 * （没有 pnpm-workspace.yaml 时，项目里 node_modules 之外的目录都算）。已安装的第三方包即使写了 private:true 也照常检查。
 */
function ownPackageMatcher(root) {
  const realRoot = safeReal(root) ?? path.resolve(root)
  const globs = workspaceGlobs(root)
  const res = (globs ?? []).filter((g) => !g.startsWith('!')).map(globToRe)
  return (dir) => {
    const real = safeReal(dir)
    if (!real) return false
    const rel = path.relative(realRoot, real)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return false
    const posix = rel.split(path.sep).join('/')
    if (posix.split('/').includes('node_modules')) return false
    if (posix === '' || globs === null) return true
    return res.some((re) => re.test(posix))
  }
}

/** 找出一个目录下安装的全部包（pnpm 的 .pnpm 结构和普通的 node_modules 都认）；本工作区自己的包不算 */
export function collectPackages(root) {
  const found = new Map()
  const isOwn = ownPackageMatcher(root)
  const add = (dir) => {
    let pkg
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    } catch {
      return
    }
    if (!pkg.name || !pkg.version) return
    if (isOwn(dir)) return
    const key = `${pkg.name}@${pkg.version}`
    if (!found.has(key)) found.set(key, { name: pkg.name, version: pkg.version, license: licenseOf(pkg) })
  }
  const scan = (nm) => {
    let entries
    try {
      entries = fs.readdirSync(nm, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === '.bin' || e.name === '.cache' || e.name === '.modules.yaml') continue
      const p = path.join(nm, e.name)
      if (e.name === '.pnpm') {
        for (const store of fs.readdirSync(p, { withFileTypes: true })) if (store.isDirectory()) scan(path.join(p, store.name, 'node_modules'))
      } else if (e.name.startsWith('@')) {
        for (const scoped of fs.readdirSync(p, { withFileTypes: true })) add(path.join(p, scoped.name))
      } else if (e.isDirectory() || e.isSymbolicLink()) add(p)
    }
  }
  scan(path.join(root, 'node_modules'))
  return [...found.values()].sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1))
}

/** 组件清单：自托管的开源系统（不在 node_modules 里，但同样要过闸门） */
function loadComponents(root) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(root, 'infra', 'components.json'), 'utf8')).components
    return (Array.isArray(list) ? list : []).map((c) => ({ name: c.name, version: String(c.version ?? ''), license: String(c.license ?? ''), component: true }))
  } catch {
    return []
  }
}

function loadWaivers(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8')).waivers
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export function evaluate(packages, waivers = []) {
  const violations = []
  const waived = []
  const counts = {}
  for (const p of packages) {
    const kind = classify(p.license)
    counts[p.license || '(未声明)'] = (counts[p.license || '(未声明)'] ?? 0) + 1
    if (kind === 'allowed') continue
    const waiver = waivers.find((w) => w.name === p.name && (!w.version || w.version === p.version) && w.license === p.license && w.reason && w.approved_by)
    // 禁用的不能豁免；有条件的和认不出来的，要有写明理由和批准人的豁免
    if (kind !== 'forbidden' && waiver) {
      waived.push({ ...p, kind, reason: waiver.reason, approved_by: waiver.approved_by })
      continue
    }
    violations.push({ ...p, kind, why: kind === 'forbidden' ? (p.license ? '禁用的许可（限制多租户、对外托管或商用，或是专有许可）' : '没有声明许可') : kind === 'conditional' ? '有条件可用的许可：要在豁免清单里写明用法和批准人' : '认不出来的许可：核对后加入允许清单或豁免清单' })
  }
  return { ok: violations.length === 0, total: packages.length, violations, waived, counts }
}

function sbom(packages) {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    components: packages.map((p) => ({ type: p.component ? 'application' : 'library', name: p.name, version: p.version, licenses: p.license ? [{ expression: p.license }] : [], ...(p.component ? {} : { purl: `pkg:npm/${p.name.replace(/^@/, '%40')}@${p.version}` }) })),
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const opt = (name) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : null
  }
  const root = path.resolve(opt('--root') ?? path.join(HERE, '..', '..'))
  const packages = [...collectPackages(root), ...loadComponents(root)]
  if (packages.length === 0) {
    process.stderr.write(`在 ${root} 下没有找到任何已安装的依赖（先 pnpm install）\n`)
    process.exit(2)
  }
  const result = evaluate(packages, loadWaivers(opt('--waivers') ?? path.join(HERE, 'license-waivers.json')))
  const out = opt('--sbom')
  if (out) fs.writeFileSync(out, `${JSON.stringify(sbom(packages), null, 2)}\n`)
  if (args.includes('--json')) process.stdout.write(`${JSON.stringify(result)}\n`)
  else {
    process.stdout.write(`许可闸门：检查了 ${result.total} 个组件，${result.violations.length} 个不合规，${result.waived.length} 个按豁免放行\n`)
    for (const v of result.violations) process.stdout.write(`  ✗ ${v.name}@${v.version}  许可：${v.license || '（未声明）'}  ${v.why}\n`)
    for (const w of result.waived) process.stdout.write(`  ○ ${w.name}@${w.version}  许可：${w.license}  豁免理由：${w.reason}（批准人：${w.approved_by}）\n`)
  }
  process.exit(result.ok ? 0 : 5)
}
