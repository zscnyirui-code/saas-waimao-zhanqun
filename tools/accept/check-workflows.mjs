#!/usr/bin/env node
// 检查 .claude/workflows 与 tools/workflows 下的 Workflow 脚本（ENG-07）：
//   - 开头是纯字面量的 export const meta，含 name、description，name 与文件名一致（.claude/workflows 下）；
//   - meta.phases 里的标题与脚本里 phase('…') 调用一一对应；
//   - 去掉 meta、把正文包进 async 函数后语法正确（Workflow 脚本允许顶层 await 与 return，不能直接交给 node --check）；
//   - 正文没有会破坏续跑的非确定写法：Date.now（含空格、方括号写法和不带括号的引用）、Date() 调用、不带参数或不带括号的
//     new Date、Math.random、performance.now、crypto.randomUUID、crypto.getRandomValues。先去掉注释、把字符串与正则
//     字面量的内容换成空格再匹配（模板字符串 ${…} 里的仍是代码），写在注释和字符串里的不算（第一轮审查 L7 L17 L27）；
//   - 每个 agent() 调用都显式指定了 model 与 effort（经 OPTS 或 ...x.opts 传入的也认）；model 不能写成档位别名
//     （全局设置把默认档位和 opus、sonnet、haiku 都映射到了不存在的模型，见 CLAUDE.md 第 5 节、B-001）。
//   node tools/accept/check-workflows.mjs [--json]
// 退出码：0 没有问题；1 有问题（逐条列出）。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIRS = ['.claude/workflows', 'tools/workflows']
const problems = []
const checked = []

/** 在本机环境里用不了的 model 取值（CLAUDE.md 第 5 节、BLOCKERS 的 B-001；B-001 解决后从这里去掉） */
const BROKEN_MODEL_ALIASES = new Set(['opus', 'sonnet', 'haiku', 'default', 'inherit'])

function splitMeta(src) {
  const m = /^\s*export const meta = (\{[\s\S]*?\n\})\n/.exec(src)
  if (!m) return null
  return { metaText: m[1], body: src.slice(m[0].length), bodyLine: m[0].split('\n').length }
}

/** 正则字面量可以出现在这些字符之后（否则 / 是除号） */
const REGEX_AFTER_CHAR = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^'])
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])

/**
 * 去掉注释，把字符串、模板字符串的文字部分、正则字面量的内容换成空格；模板字符串 ${…} 里的仍按代码处理。
 * Date['now'] 这类用字符串下标的成员访问改写成 Date.now。结果与原文等长、换行位置不变，可以按下标对回原文。
 */
function stripCode(src) {
  const out = []
  const blank = (s) => s.replace(/[^\n]/g, ' ')
  const tplDepths = [] // 每进入一个 ${ 记下当时的花括号深度
  let depth = 0
  let inTemplate = false
  let prevChar = '' // 代码里上一个有意义的字符
  let prevWord = '' // 代码里上一个词（判断 / 是不是正则的开头）
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    if (inTemplate) {
      if (c === '\\') {
        out.push(blank(src.slice(i, i + 2)))
        i += 2
      } else if (c === '`') {
        out.push('`')
        i++
        inTemplate = false
        prevChar = '`'
        prevWord = ''
      } else if (c === '$' && src[i + 1] === '{') {
        out.push('${')
        i += 2
        tplDepths.push(depth)
        inTemplate = false
        prevChar = '{'
        prevWord = ''
      } else {
        out.push(c === '\n' ? '\n' : ' ')
        i++
      }
      continue
    }
    const d = src[i + 1]
    if (c === '/' && d === '/') {
      const j = src.indexOf('\n', i)
      const e = j < 0 ? n : j
      out.push(blank(src.slice(i, e)))
      i = e
      continue
    }
    if (c === '/' && d === '*') {
      const j = src.indexOf('*/', i + 2)
      const e = j < 0 ? n : j + 2
      out.push(blank(src.slice(i, e)))
      i = e
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      const closed = j < n && src[j] === c
      const end = closed ? j : Math.min(j, n) // 没有闭合的字符串到行尾为止
      out.push(c + blank(src.slice(i + 1, end)) + (closed ? c : ''))
      i = closed ? j + 1 : end
      prevChar = c
      prevWord = ''
      continue
    }
    if (c === '`') {
      out.push('`')
      i++
      inTemplate = true
      continue
    }
    if (c === '/' && (REGEX_AFTER_CHAR.has(prevChar) || REGEX_AFTER_WORD.has(prevWord))) {
      let j = i + 1
      let inClass = false
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') j += 2
        else if (inClass) {
          if (src[j] === ']') inClass = false
          j++
        } else if (src[j] === '[') {
          inClass = true
          j++
        } else if (src[j] === '/') break
        else j++
      }
      if (j < n && src[j] === '/') {
        let e = j + 1
        while (e < n && /[a-z]/i.test(src[e])) e++
        out.push(`/${blank(src.slice(i + 1, j))}/${src.slice(j + 1, e)}`)
        i = e
        prevChar = 'x'
        prevWord = ''
        continue
      }
    }
    if (c === '[') {
      const m = /\[\s*(['"])([A-Za-z_$][\w$]*)\1\s*\]/y
      m.lastIndex = i
      const hit = m.exec(src)
      if (hit) {
        const seg = hit[0]
        out.push(`.${hit[2]}${blank(seg.slice(hit[2].length + 1))}`)
        i += seg.length
        prevChar = 'x'
        prevWord = hit[2]
        continue
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      const w = /[A-Za-z_$][\w$]*/y
      w.lastIndex = i
      const word = w.exec(src)[0]
      out.push(word)
      i += word.length
      prevChar = 'x'
      prevWord = word
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      if (tplDepths.length && tplDepths[tplDepths.length - 1] === depth) {
        tplDepths.pop()
        out.push('}')
        i++
        inTemplate = true
        continue
      }
      depth--
    }
    out.push(c)
    i++
    if (!/\s/.test(c)) {
      prevChar = c
      prevWord = ''
    }
  }
  return out.join('')
}

/** 会破坏续跑的非确定写法（在 stripCode 之后的代码上匹配） */
const NONDETERMINISTIC = [
  { what: 'Date.now', re: /\bDate\s*\??\.\s*now\b/g },
  { what: 'Math.random', re: /\bMath\s*\??\.\s*random\b/g },
  { what: 'performance.now', re: /\bperformance\s*\??\.\s*now\b/g },
  { what: 'crypto.randomUUID', re: /\bcrypto\s*\??\.\s*randomUUID\b/g },
  { what: 'crypto.getRandomValues', re: /\bcrypto\s*\??\.\s*getRandomValues\b/g },
  { what: '不带参数的 new Date', re: /\bnew\s+Date\b(?:\s*\(\s*\)|(?!\s*\())/g },
  // Date() 当函数调用（返回当前时间的字符串）；new Date(…) 带参数的、x.Date(…)、toDate(…) 不算
  { what: 'Date() 调用', re: /\bDate\s*\(/g, skip: (before) => /(?:^|[^\w$])new\s*$/.test(before) || /[.]\s*$/.test(before) || /\bfunction\s*$/.test(before) },
]

for (const dir of DIRS) {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) continue
  for (const f of fs.readdirSync(abs).filter((x) => x.endsWith('.js')).sort()) {
    const rel = path.join(dir, f)
    const src = fs.readFileSync(path.join(abs, f), 'utf8')
    const bad = (msg) => problems.push(`${rel}：${msg}`)
    const parts = splitMeta(src)
    if (!parts) {
      bad('开头必须是 export const meta = { … }（纯字面量）')
      continue
    }
    let meta
    try {
      // meta 必须是纯字面量：不引用任何变量、不调用函数
      meta = Function(`"use strict"; return (${parts.metaText})`)()
    } catch (e) {
      bad(`meta 不是纯字面量：${e.message}`)
      continue
    }
    if (typeof meta.name !== 'string' || !meta.name) bad('meta.name 缺失')
    if (typeof meta.description !== 'string' || !meta.description) bad('meta.description 缺失')
    if (dir === '.claude/workflows' && meta.name !== f.replace(/\.js$/, '').replace(/\.workflow$/, '')) bad(`meta.name（${meta.name}）要与文件名一致，才能按名调用`)
    const declared = new Set((meta.phases ?? []).map((p) => p.title))
    const used = new Set([...parts.body.matchAll(/phase\s*:\s*'([^']+)'|phase\('([^']+)'\)/g)].map((m) => m[1] ?? m[2]))
    for (const u of used) if (!declared.has(u)) bad(`用到了没在 meta.phases 里声明的阶段：${u}`)

    const code = stripCode(parts.body)
    const lineOf = (index) => parts.bodyLine + (code.slice(0, index).match(/\n/g)?.length ?? 0)

    // 非确定写法（L7 L17 L27）
    const hits = []
    for (const rule of NONDETERMINISTIC) {
      rule.re.lastIndex = 0
      for (const m of code.matchAll(rule.re)) {
        if (rule.skip?.(code.slice(Math.max(0, m.index - 40), m.index))) continue
        hits.push({ index: m.index, text: `第 ${lineOf(m.index)} 行 ${rule.what}` })
      }
    }
    if (hits.length) bad(`正文用了会破坏续跑的非确定写法：${hits.sort((a, b) => a.index - b.index).map((h) => h.text).join('、')}`)

    // 每个 agent( 调用的参数里要有 model 与 effort（按括号配对取出整个调用；字符串已换成空格，不会被里面的括号干扰）
    for (const m of code.matchAll(/(?<![\w$.])agent\s*\(/g)) {
      let depth = 0
      let i = m.index + m[0].length - 1
      for (; i < code.length; i++) {
        if (code[i] === '(') depth++
        else if (code[i] === ')' && --depth === 0) break
      }
      const call = code.slice(m.index, i + 1)
      const snippet = `${parts.body.slice(m.index, m.index + 80).replace(/\s+/g, ' ')}…`
      const viaOpts = /\.\.\.\s*[\w$]+\.opts\b|\bOPTS\b/.test(call)
      if (!/\bmodel\s*:/.test(call) && !viaOpts) bad(`第 ${lineOf(m.index)} 行的 agent() 调用没有显式指定 model：${snippet}`)
      if (!/\beffort\s*:/.test(call) && !viaOpts) bad(`第 ${lineOf(m.index)} 行的 agent() 调用没有显式指定 effort（CLAUDE.md 第 5 节）：${snippet}`)
    }
    // model 写成了本机用不了的档位别名
    for (const m of code.matchAll(/\bmodel\s*:\s*/g)) {
      const at = m.index + m[0].length
      const lit = /^(['"`])([^'"`\n]*)\1/.exec(parts.body.slice(at, at + 80))
      if (lit && BROKEN_MODEL_ALIASES.has(lit[2].trim().toLowerCase())) bad(`第 ${lineOf(m.index)} 行 model 写成了档位别名 '${lit[2]}'，本机会报模型不存在：写 'fable' 或完整模型 ID（CLAUDE.md 第 5 节）`)
    }

    // 语法：把正文包进 async 函数，交给 node --check
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wfcheck-')), 'body.mjs')
    fs.writeFileSync(tmp, `const args = undefined, budget = {}, agent = async () => null, parallel = async () => [], pipeline = async () => [], phase = () => {}, log = () => {}, workflow = async () => null\nexport default async function main() {\n${parts.body}\n}\n`)
    const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' })
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true })
    if (r.status !== 0) bad(`语法错误：${(r.stderr || '').split('\n').filter((l) => l && !l.includes('trust settings')).slice(0, 6).join(' | ')}`)
    checked.push(rel)
  }
}

if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify({ ok: problems.length === 0, checked, problems })}\n`)
else {
  process.stdout.write(`Workflow 脚本检查：${checked.length} 个文件，${problems.length} 个问题\n`)
  for (const p of problems) process.stdout.write(`  ✗ ${p}\n`)
}
process.exit(problems.length === 0 ? 0 : 1)
