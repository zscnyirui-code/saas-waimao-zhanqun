#!/usr/bin/env node
// 检查 Markdown 文档里的相对链接是否都指向存在的文件。
//   node tools/accept/check-links.mjs [目录或文件…]   默认检查 docs、根目录下的 *.md、.claude/skills
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ['docs', '.claude/skills', ...fs.readdirSync(ROOT).filter((n) => n.endsWith('.md'))]
const SKIP_DIRS = new Set(['node_modules', '.git', '.tools', '.data', '.backups'])

function collect(p, out) {
  const full = path.resolve(ROOT, p)
  if (!fs.existsSync(full)) return
  const st = fs.statSync(full)
  if (st.isDirectory()) {
    for (const e of fs.readdirSync(full)) if (!SKIP_DIRS.has(e)) collect(path.join(p, e), out)
  } else if (full.endsWith('.md')) out.push(full)
}
const files = []
for (const t of targets) collect(t, files)

let total = 0
const broken = []
for (const file of files) {
  // 代码块里的内容不当链接看
  const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '')
  for (const m of text.matchAll(/\]\(([^)\s]+?)(?:\s+"[^"]*")?\)/g)) {
    const link = m[1]
    if (/^(https?:|mailto:|#|tel:)/.test(link)) continue
    total++
    const target = path.resolve(path.dirname(file), decodeURIComponent(link.split('#')[0]))
    if (!fs.existsSync(target)) broken.push(`${path.relative(ROOT, file)} → ${link}`)
  }
}
process.stdout.write(`检查了 ${files.length} 个文件里的 ${total} 个相对链接，失效 ${broken.length} 个\n`)
for (const b of broken.slice(0, 50)) process.stdout.write(`  失效：${b}\n`)
process.exit(broken.length ? 1 : 0)
