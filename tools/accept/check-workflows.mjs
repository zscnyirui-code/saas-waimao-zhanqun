#!/usr/bin/env node
// 检查 .claude/workflows 与 tools/workflows 下的 Workflow 脚本（ENG-07）：
//   - 开头是纯字面量的 export const meta，含 name、description，name 与文件名一致（.claude/workflows 下）；
//   - meta.phases 里的标题与脚本里 phase('…') 调用一一对应；
//   - 去掉 meta、把正文包进 async 函数后语法正确（Workflow 脚本允许顶层 await 与 return，不能直接交给 node --check）；
//   - 正文没有用 Date.now()、Math.random()、不带参数的 new Date()（会破坏续跑）；
//   - 每个 agent() 调用都显式指定了 model（全局设置把默认档位映射到了不存在的模型，见 CLAUDE.md 第 5 节）。
//   node tools/accept/check-workflows.mjs [--json]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIRS = ['.claude/workflows', 'tools/workflows']
const problems = []
const checked = []

function splitMeta(src) {
  const m = /^\s*export const meta = (\{[\s\S]*?\n\})\n/.exec(src)
  if (!m) return null
  return { metaText: m[1], body: src.slice(m[0].length) }
}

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
    if (/Date\.now\(\)|Math\.random\(\)|new Date\(\s*\)/.test(parts.body)) bad('正文用了 Date.now()、Math.random() 或不带参数的 new Date()，会破坏续跑')
    // 每个 agent( 调用的参数里要有 model（按括号配对取出整个调用）
    for (const m of parts.body.matchAll(/\bagent\(/g)) {
      let depth = 0
      let i = m.index + 'agent'.length
      for (; i < parts.body.length; i++) {
        const ch = parts.body[i]
        if (ch === '(') depth++
        else if (ch === ')' && --depth === 0) break
      }
      const call = parts.body.slice(m.index, i + 1)
      if (!/\bmodel\s*:|\.\.\.\s*\w+\.opts|OPTS\b/.test(call)) bad(`有 agent() 调用没有显式指定 model：${call.slice(0, 80).replace(/\s+/g, ' ')}…`)
    }
    // 语法：把正文包进 async 函数，交给 node --check
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wfcheck-')), 'body.mjs')
    fs.writeFileSync(tmp, `const args = undefined, budget = {}, agent = async () => null, parallel = async () => [], pipeline = async () => [], phase = () => {}, log = () => {}, workflow = async () => null\nexport default async function main() {\n${parts.body}\n}\n`)
    const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' })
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
