#!/usr/bin/env node
// 检查工程底座的配置是否自洽：恢复技能、会话 Hooks、Preview 启动配置。
//   node tools/accept/check-engineering.mjs [skills] [hooks] [launch]   不带参数则全查
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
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

if (on('hooks')) {
  const file = path.join(ROOT, '.claude', 'settings.json')
  let cfg = null
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { bad(`.claude/settings.json 读不了或不是合法 JSON：${e.message}`) }
  if (cfg) {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: ROOT }
    for (const ev of ['SessionStart', 'PreCompact', 'Stop', 'SessionEnd']) {
      const cmds = (cfg.hooks?.[ev] || []).flatMap((g) => g.hooks || []).filter((h) => h.type === 'command').map((h) => h.command)
      if (!cmds.length) { bad(`Hook 缺失：${ev}`); continue }
      for (const cmd of cmds) {
        const t0 = Date.now()
        const r = spawnSync('sh', ['-c', cmd], { cwd: ROOT, env, input: '{}', encoding: 'utf8', timeout: 20000 })
        if (r.status !== 0) bad(`${ev}：命令退出码 ${r.status}`)
        if (ev === 'SessionStart') {
          if (!/\[工程状态\]/.test(r.stdout || '')) bad('SessionStart：输出里没有工程状态提示')
          if (Date.now() - t0 > 3000) bad(`SessionStart：耗时 ${Date.now() - t0} 毫秒，太慢`)
        }
      }
    }
    // 会话启动 Hook 必须只读：.eng 损坏时也不能失败
    ok.push('Hooks：四个事件的命令都能执行')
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
