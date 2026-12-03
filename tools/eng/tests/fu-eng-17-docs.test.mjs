// FU-ENG-17-DOCS 验收测试（不变量）。
// 依据：docs/engineering/reviews/ENG-17-cross-review.md 发现清单的三条低级发现：
//   1) 急停语义：AGENTS_STOP=1 期间，非 claude/、agent/ 分支且所有者在当前 head 贴了 agents:manual 的 PR 仍放行，
//      AGENTS-ON-GITHUB.md 里“自驱 PR 一律不通过”与实际不符；
//   2) plan.mjs 的 formatAutoMarker / parseAutoMarker / autoProblems（3.15）已无调用方，应标“已废弃、不得接入 policy”，
//      且 tools/ 下任何非测试代码都不得调用它们（否则重开 ENG-17 高级发现的宽松路径）；
//   3) AGENTS-ON-GITHUB.md 仍写“没有标记的再过 3.14”（现为 3.16）；claude-auto-routine.md 的受保护路径清单
//      应以 isProtectedPath（tools/eng/github/plan.mjs）为准。
// 只读源码与文档，不改任何文件。

import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import * as plan from '../github/plan.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
const PLAN_PATH = 'tools/eng/github/plan.mjs'
const DEPRECATED = ['formatAutoMarker', 'parseAutoMarker', 'autoProblems']

// ---------------------------------------------------------------- 工具

/** 去掉 JS 注释（行注释与块注释），保留字符串；足够用于“代码里有没有引用某标识符”的判断。 */
function stripComments(src) {
  let out = ''
  let i = 0
  let q = null
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (q) {
      out += c
      if (c === '\\') {
        out += n ?? ''
        i += 2
        continue
      }
      if (c === q) q = null
      i++
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      q = c
      out += c
      i++
      continue
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2)
      const chunk = end < 0 ? src.slice(i) : src.slice(i, end + 2)
      out += chunk.replace(/[^\n]/g, ' ')
      i = end < 0 ? src.length : end + 2
      continue
    }
    out += c
    i++
  }
  return out
}

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, acc)
    else if (/\.(mjs|cjs|js|ts|mts|cts)$/.test(name)) acc.push(p)
  }
  return acc
}

const isTestFile = (rel) => {
  const parts = rel.split('/')
  return parts.includes('tests') || parts.includes('test') || parts.includes('__tests__') || /\.(test|spec)\.[mc]?[jt]s$/.test(rel)
}

/** 函数定义行之前、上一个顶层声明结束之后的那段文字（即“定义上方”的注释区域）。 */
function leadingRegion(src, fnName) {
  const lines = src.split('\n')
  const idx = lines.findIndex((l) => new RegExp(`^export\\s+(async\\s+)?function\\s+${fnName}\\s*\\(`).test(l))
  assert.notEqual(idx, -1, `${PLAN_PATH} 里找不到 export function ${fnName}`)
  let j = idx - 1
  // 向上收集紧邻的注释行与空行，直到碰到代码行
  while (j >= 0) {
    const t = lines[j].trim()
    if (t === '' || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.endsWith('*/')) j--
    else break
  }
  return lines
    .slice(j + 1, idx)
    .filter((l) => /^\s*(\/\/|\/\*|\*)/.test(l))
    .join('\n')
}

// ---------------------------------------------------------------- 1. 3.15 三个函数已废弃

test('plan.mjs 仍导出 3.15 的三个函数（本测试针对的就是它们）', () => {
  for (const n of DEPRECATED) assert.equal(typeof plan[n], 'function', `${n} 应仍从 plan.mjs 导出`)
})

for (const n of DEPRECATED) {
  test(`${n}：定义上方的注释写明“已废弃”与“不得接入 policy”`, () => {
    const region = leadingRegion(read(PLAN_PATH), n)
    assert.ok(region.includes('已废弃'), `${n} 定义上方的注释缺“已废弃”字样；实际注释：\n${region || '（无）'}`)
    assert.ok(region.includes('不得接入 policy'), `${n} 定义上方的注释缺“不得接入 policy”字样；实际注释：\n${region || '（无）'}`)
  })
}

test('plan.mjs 内部除定义本身外不调用这三个函数', () => {
  const code = stripComments(read(PLAN_PATH))
  for (const n of DEPRECATED) {
    const all = code.match(new RegExp(`\\b${n}\\b`, 'g')) ?? []
    const defs = code.match(new RegExp(`\\bfunction\\s+${n}\\s*\\(`, 'g')) ?? []
    assert.equal(defs.length, 1, `${n} 应恰好定义一次`)
    assert.equal(all.length, 1, `${PLAN_PATH} 除定义外还引用了 ${n}（${all.length - 1} 处）`)
  }
})

test('tools/eng/cli.mjs 与 tools/eng/github/cli.mjs（policy 所在）不引用这三个函数', () => {
  for (const f of ['tools/eng/cli.mjs', 'tools/eng/github/cli.mjs']) {
    const code = stripComments(read(f))
    for (const n of DEPRECATED) assert.doesNotMatch(code, new RegExp(`\\b${n}\\b`), `${f} 引用了已废弃的 ${n}`)
    assert.doesNotMatch(code, /agents-auto/, `${f} 的代码仍按 agents-auto 标记分流（3.15 已废弃）`)
  }
})

test('tools/ 下任何非测试源码都不 import 或调用这三个函数', () => {
  const files = walk(join(ROOT, 'tools'))
  assert.ok(files.length > 10, '应扫描到 tools/ 下的源码')
  const hits = []
  for (const abs of files) {
    const rel = relative(ROOT, abs).split(sep).join('/')
    if (rel === PLAN_PATH || isTestFile(rel)) continue
    const code = stripComments(readFileSync(abs, 'utf8'))
    for (const n of DEPRECATED) if (new RegExp(`\\b${n}\\b`).test(code)) hits.push(`${rel}: ${n}`)
  }
  assert.deepEqual(hits, [], `以下非测试文件引用了已废弃函数：\n${hits.join('\n')}`)
})

// ---------------------------------------------------------------- 2. AGENTS-ON-GITHUB.md

const GH_DOC = 'docs/engineering/AGENTS-ON-GITHUB.md'

test('AGENTS-ON-GITHUB.md 不再写“没有标记的再过 3.14”，策略检查段改写为 3.16', () => {
  const doc = read(GH_DOC)
  assert.ok(!doc.includes('没有标记的再过 3.14'), '仍含过时表述“没有标记的再过 3.14”')
  const line = doc.split('\n').find((l) => l.includes('所有 PR 都过 3.13'))
  assert.ok(line, '找不到策略检查段“所有 PR 都过 3.13”那一行')
  assert.match(line, /3\.16/, `策略检查段应写明走 3.16；实际：${line.trim()}`)
  assert.doesNotMatch(line, /再过 3\.14/, `策略检查段仍写“再过 3.14”：${line.trim()}`)
})

test('AGENTS-ON-GITHUB.md 不再有“自驱 PR 一律不通过”的绝对表述', () => {
  const doc = read(GH_DOC)
  assert.ok(!doc.includes('自驱 PR 一律不通过'), '仍含与实际不符的“自驱 PR 一律不通过”')
})

test('AGENTS-ON-GITHUB.md 的急停说明写明 agents:manual 例外（同一行同时出现 AGENTS_STOP 与 agents:manual）', () => {
  const lines = read(GH_DOC).split('\n')
  const stopLines = lines.filter((l) => l.includes('AGENTS_STOP'))
  assert.ok(stopLines.length > 0, '文档里应有 AGENTS_STOP 的说明')
  const both = stopLines.filter((l) => l.includes('agents:manual'))
  assert.ok(
    both.length > 0,
    `没有任何急停说明同时提到 agents:manual 例外；现有 AGENTS_STOP 行：\n${stopLines.map((l) => l.trim()).join('\n')}`,
  )
  // 例外的前提是非 claude/、agent/ 分支：说明里要点出分支条件
  assert.ok(
    both.some((l) => l.includes('claude/') && l.includes('agent/')),
    `急停例外说明应写明是非 claude/、agent/ 分支；实际：\n${both.map((l) => l.trim()).join('\n')}`,
  )
})

// ---------------------------------------------------------------- 3. claude-auto-routine.md 受保护路径清单

const ROUTINE_DOC = 'docs/engineering/agents/claude-auto-routine.md'

/** 从 plan.mjs 源码里取 isProtectedPath 用到的常量；取不到就用固定清单兜底（两者取并集）。 */
function implTopLevelEntries() {
  const src = read(PLAN_PATH)
  const grab = (name) => {
    const m = src.match(new RegExp(`const\\s+${name}\\s*=\\s*(?:new Set\\()?\\[([^\\]]*)\\]`))
    return m ? [...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => x[1] ?? x[2]) : []
  }
  const prefixes = grab('PROTECTED_PREFIXES')
  const dirs = grab('PROTECTED_DIRS').map((d) => `${d}/`)
  const names = grab('PROTECTED_NAMES')
  const fixed = [
    '.github/', 'tools/', 'infra/deploy/', 'infra/environments/',
    '.claude/', '.agents/', '.gemini/', '.codex/',
    'claude.md', 'agents.md', 'gemini.md', '.mcp.json', '.gitattributes', '.gitmodules', '.lfsconfig',
    'package.json', '.env',
  ]
  return [...new Set([...fixed, ...prefixes, ...dirs, ...names])]
}

const sampleFor = (entry) => {
  let e = entry.replace(/^根目录(的)?\s*/, '').replace(/^任意层级(的)?\s*/, '').trim()
  if (e.endsWith('*')) e = e.replace(/\*+$/, '')
  if (e.endsWith('/')) return `${e}x.txt`
  return e
}

function routineList() {
  const doc = read(ROUTINE_DOC)
  const start = doc.search(/受保护路径[（(]/)
  assert.ok(start >= 0, `${ROUTINE_DOC} 里找不到“受保护路径（…）”清单`)
  // 按括号配对取清单（允许清单内部再有括号说明）
  let i = doc.indexOf('受保护路径', start) + '受保护路径'.length
  let depth = 0
  let raw = ''
  for (; i < doc.length; i++) {
    const c = doc[i]
    if (c === '（' || c === '(') {
      depth++
      if (depth === 1) continue
    } else if (c === '）' || c === ')') {
      depth--
      if (depth === 0) break
    }
    raw += c
  }
  assert.equal(depth, 0, '受保护路径清单的括号未闭合')
  return { doc, raw, items: raw.split(/[、，,]/).map((s) => s.replace(/`/g, '').trim()).filter(Boolean) }
}

test('isProtectedPath 位于 tools/eng/github/plan.mjs 并对任意层级的 .claude/ 生效（前提核对）', () => {
  assert.equal(typeof plan.isProtectedPath, 'function')
  assert.equal(plan.isProtectedPath('apps/admin/.claude/settings.json'), true)
  assert.equal(plan.isProtectedPath('.lfsconfig'), true)
  assert.equal(plan.isProtectedPath('docs/readme.md'), false)
})

test('claude-auto-routine.md 清单里的每个条目都被 isProtectedPath 判为受保护', () => {
  const { items } = routineList()
  const bad = items.filter((it) => !plan.isProtectedPath(sampleFor(it)))
  assert.deepEqual(bad, [], `清单里这些条目按 isProtectedPath 并不受保护：${bad.join('、')}`)
})

test('isProtectedPath 认定的每个顶层条目都出现在 claude-auto-routine.md 的清单里', () => {
  const { raw } = routineList()
  const low = raw.replace(/`/g, '').toLowerCase()
  const missing = []
  for (const e of implTopLevelEntries()) {
    assert.equal(plan.isProtectedPath(sampleFor(e)), true, `兜底清单与实现不一致：${e}`)
    const esc = e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(^|[^a-z0-9._/-])${esc}`)
    if (!re.test(low)) missing.push(e)
  }
  assert.deepEqual(missing, [], `清单缺少：${missing.join('、')}`)
})

test('claude-auto-routine.md 说明 .claude/ 在任意层级都受保护', () => {
  const { raw } = routineList()
  assert.match(raw, /(任意|任何)(目录)?层级(的)?\s*`?\.claude\/?`?/, `清单应写明“任意层级的 .claude/”；实际：${raw}`)
})
