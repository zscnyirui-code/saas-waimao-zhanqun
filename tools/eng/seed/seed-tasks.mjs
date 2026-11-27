#!/usr/bin/env node
// 把任务表灌进工程状态：工程底座、冻结接口阶段、60 个模块、7 条主链路。
// 幂等：已存在的任务跳过，缺的依赖补上。模块信息取自 docs/spec/manifest.json。
//   node tools/eng/seed/seed-tasks.mjs [--root <dir>]
import fs from 'node:fs'
import path from 'node:path'
import { loadState, makeCtx } from '../lib/store.mjs'
import { taskAdd, taskDep } from '../lib/tasks.mjs'
import { parseArgs } from '../lib/util.mjs'

const { opts } = parseArgs(process.argv.slice(2))
const ctx = makeCtx(opts)
const manifest = JSON.parse(fs.readFileSync(path.join(ctx.root, 'docs', 'spec', 'manifest.json'), 'utf8'))

const T = []
const add = (id, title, kind, priority, deps = [], extra = {}) => T.push({ id, title, kind, priority, deps, ...extra })

// ---------- 工程底座（恢复能力优先，方案之外、所有者的强制要求）----------
add('ENG-01', '工程状态系统 CLI（tools/eng）：事件日志、任务与锁、证据、检查点、恢复、备份', 'infra', 'P0', [], { accept: 'tools/eng/tests 全部通过；规格 docs/engineering/ENG-STATE-SPEC.md 的每条行为有测试' })
add('ENG-02', '恢复能力验收：十二个中断场景实测通过', 'infra', 'P0', ['ENG-01'], { accept: 'recovery-acceptance 的 R01–R12 全部通过；真实项目上演练一次恢复并留证据' })
add('ENG-03', '项目级恢复 Skills（八个）', 'infra', 'P0', ['ENG-01'], { accept: '八个 SKILL.md 存在、格式正确、引用的命令都真实存在' })
add('ENG-04', '会话 Hooks：启动时状态与恢复提示、压缩前与结束时自动检查点', 'infra', 'P0', ['ENG-01'], { accept: 'settings.json 合法；每条 Hook 命令经管道测试；会话启动 Hook 只读且不失败' })
add('ENG-05', '开发服务栈与本机 PostgreSQL 18（Preview 通道）', 'infra', 'P0', [], { accept: 'stack 启动后数据库就绪、迁移自动应用、心跳文件可读；崩溃自动重启' })
add('ENG-06', '本地备份与恢复演练', 'infra', 'P0', ['ENG-01'], { accept: '真实项目做一次 backup create → verify → restore 到新目录 → 其中 verify 通过' })
add('ENG-07', '可复用的项目级 Workflows 与 Agent 规程', 'infra', 'P1', ['ENG-01'], { accept: '.claude/workflows 下的工作流可按名调用；有输入、输出、重试上限与终止条件' })
add('ENG-08', '统一验收脚本 tools/accept', 'infra', 'P1', ['ENG-01'], { accept: 'pnpm accept 一条命令跑完类型检查、规范检查、全部测试、许可闸门、密钥扫描，并输出报告' })
add('ENG-09', '持久化工程文档：PRD、ARCHITECTURE、API、DATABASE、SECURITY、TESTING、DEPLOYMENT、ACCEPTANCE', 'infra', 'P1', [], { accept: '各文档与实际代码一致；链接可达' })
add('ENG-10', 'Figma 项目文件、设计令牌与状态登记', 'infra', 'P2', ['ENG-01'], { accept: 'Figma 文件已建并登记；令牌以代码为准同步；恢复流程能重新识别' })

// ---------- 冻结接口阶段（方案 §8.2，J1、J2、J4、J5）----------
add('FRZ-01', '单仓骨架与工具链（pnpm 工作区、TypeScript、Biome、Vitest、Turborepo）', 'freeze', 'P0', [], { module: 'J1', accept: '根目录 install、typecheck、lint、test 都能跑' })
add('FRZ-02', '规格导入 docs/spec（J2-01、J2-02）', 'freeze', 'P0', [], { module: 'J2', accept: '60 张模块卡、19 张线卡、共用规范、manifest 已导入；内部链接全部可达' })
add('FRZ-03', '数据访问层与迁移器 packages/db（PG 与 PGlite 双驱动、带租户上下文的事务）', 'freeze', 'P0', ['FRZ-01'], { module: 'J1', accept: '基线脚本的 17 项断言在 PGlite 与真实 PostgreSQL 18 上都通过；迁移器的失败回滚、防篡改有测试' })
add('FRZ-04', '数据模型按方案 §6 改到位：全部新表、修改、行级安全与隔离测试', 'freeze', 'P0', ['FRZ-03'], { accept: '§6 列出的每张表都已建或有记录在案的处理；每张租户表有跨租户读写被拒的断言；真实库上全量迁移通过' })
add('FRZ-05', '共享结构定稿：站点配置、事实引用、领域事件、内部接口的类型', 'freeze', 'P0', ['FRZ-01'], { accept: 'packages/sitespec 与 packages/core 的类型与 JSON Schema 有测试；示例数据通过校验，非法数据被拒' })
add('FRZ-06', '外部系统的适配器接口，各带 builtin 与 sandbox 实现的骨架', 'freeze', 'P0', ['FRZ-04', 'FRZ-05'], { module: 'J5', accept: '九个开源系统与各外部服务各有一个接口、一个可用实现；适配器契约测试通过' })
add('FRZ-07', '九个自托管开源系统的部署定义与最小验证（infra/）', 'freeze', 'P2', ['FRZ-06'], { module: 'J5', accept: '每个系统：建一个租户、做一个动作、按租户删掉。本机没有容器运行时，做不了——见阻塞项' })
add('FRZ-08', '质量门禁：类型检查、规范检查、测试、许可闸门、密钥与依赖扫描（J3、J5-02）', 'freeze', 'P0', ['FRZ-01'], { module: 'J3', accept: '门禁脚本能拦下一个禁用许可的依赖和一个提交进来的密钥' })
add('FRZ-09', '应用骨架：商户后台、官网、运营台、买家站点、渲染器；界面基础与中英文文案', 'freeze', 'P0', ['FRZ-03', 'FRZ-05'], {
  accept: '各应用能启动；后台能登录到空首页；键盘可操作；中英文切换。Claude 通过官方 Figma MCP 自动创建商户后台外壳和首页的可编辑桌面、移动端设计稿，包含共用组件和设计变量，再按稿实现 apps/admin。验收须登记 Figma 文件与 Frame 链接、设计及令牌版本、代码路径，以及桌面和移动端截图对照结果。',
})

// ---------- 60 个模块 ----------
const FRZ_BASE = ['FRZ-04', 'FRZ-05', 'FRZ-06']
const MODULE_DEPS = {
  A1: ['FRZ-09'], A2: ['A1'], A3: ['B1', 'C2', 'A5'], A4: ['A2'], A5: ['A2'], A6: ['A2'], A7: ['A2'],
  B1: ['B2', 'H2'], B2: ['A2'], B3: ['B2'], B4: ['B2'], B5: ['A2'], B6: ['B2'], B7: ['B2'],
  C1: ['B2', 'B6'], C2: ['C1', 'H1', 'H3'], C3: ['C1'], C4: ['C2'], C5: ['C1', 'B7'], C6: ['C1'], C7: ['C6'], C8: ['C7'], C9: ['C7'], C10: ['C1'],
  D1: ['C7'], D2: ['D1'], D3: ['D2', 'H1'], D4: ['D2'], D5: ['D2', 'H4'],
  E1: ['D4', 'B4'], E2: ['A2'], E3: ['E1', 'E2'], E4: ['E3'],
  F1: ['A2'], F2: ['F1', 'B2', 'H1'], F3: ['F2', 'H6'], F4: ['B5'],
  G1: ['C7'], G2: ['D2', 'G1'], G3: ['F3'], G4: ['G2'],
  H1: ['A2'], H2: ['A2'], H3: ['H1'], H4: ['B2', 'H1'], H5: ['H1'], H6: ['H2'], H7: ['H4', 'D2'],
  I1: ['A2', 'I3'], I2: ['I1'], I3: ['A2'], I4: ['A5', 'H1'], I5: ['I1'], I6: [], I7: ['FRZ-09'],
  J1: ['FRZ-01'], J2: ['FRZ-02'], J3: ['FRZ-08'], J4: ['ENG-05'], J5: ['FRZ-06'],
}
// 优先级：先保主链路 1（注册到发布）与 4（导入到确认到建站）经过的线，再做其余 R1，最后 R2
const LINE_PRIORITY = { 1: 'P0', 2: 'P0', 3: 'P0', 4: 'P0', 5: 'P0', 6: 'P0', 7: 'P0', 8: 'P0', 9: 'P0', 10: 'P0', 12: 'P0', 11: 'P1', 13: 'P1', 14: 'P1', 15: 'P2', 16: 'P2', 17: 'P2', 18: 'P2', 19: 'P2' }
const mid = (m) => (/^(ENG|FRZ)-/.test(m) ? m : `M-${m}`)
for (const m of manifest.modules.filter((x) => x.in_first_48h)) {
  const fps = m.function_points.filter((f) => f.this_round).map((f) => f.id)
  const deps = [...new Set([...(m.domain === 'J' ? [] : FRZ_BASE), ...(MODULE_DEPS[m.id] || []).map(mid)])]
  add(`M-${m.id}`, `模块 ${m.id} ${m.name}（${m.release}，${fps.length} 个功能点）`, 'module', m.domain === 'J' ? 'P0' : LINE_PRIORITY[m.line] || 'P2', deps, {
    module: m.id, line: m.line, fps,
    accept: `docs/spec/modules/ 里 ${m.id} 的“验收”一栏有自动化测试且全绿；功能点逐条有测试；有跨租户测试；关键动作写审计日志；后台文案中英文齐全`,
  })
}

// ---------- 七条主链路 ----------
const lineModules = (lines) => manifest.modules.filter((m) => m.in_first_48h && lines.includes(m.line)).map((m) => `M-${m.id}`)
for (const c of manifest.chains) {
  add(`CH-${c.no}`, `主链路 ${c.no}：${c.name}（端到端）`, 'chain', c.no <= 5 ? 'P0' : 'P2', lineModules(c.lines), {
    accept: `浏览器端到端跑通并留截图与日志；${c.no >= 6 ? '在沙箱适配器上运行，结果如实标注为沙箱' : '在本机服务栈上运行'}`,
  })
}

// ---------- 写入 ----------
const state = loadState(ctx)
let added = 0
let depsAdded = 0
for (const t of T) {
  if (state.tasks[t.id]) continue
  taskAdd(ctx, { id: t.id, title: t.title, kind: t.kind, priority: t.priority, module: t.module, line: t.line, fps: (t.fps || []).join(','), accept: t.accept })
  added++
}
const after = loadState(ctx)
for (const t of T) {
  for (const d of t.deps) {
    if (!after.tasks[d]) throw new Error(`任务 ${t.id} 依赖的 ${d} 不在任务表里`)
    if (!after.tasks[t.id].deps.includes(d)) {
      taskDep(ctx, 'add', t.id, d)
      depsAdded++
    }
  }
}
const final = loadState(ctx)
const counts = {}
for (const t of Object.values(final.tasks)) counts[t.status] = (counts[t.status] || 0) + 1
process.stdout.write(`任务表：共 ${Object.keys(final.tasks).length} 个（本次新增 ${added} 个，补依赖 ${depsAdded} 条）；${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join('，')}\n`)
