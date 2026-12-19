// ENG-25-AGY2-UI-DIRECTIVE（J2-03 测试先行）：验证新加入的无限额度 UI 前端主力 agy2 的角色路由、专属作战令、档位 A P0 门禁与上岗手册契约。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DIRECTIVE_REL_PATH,
  detectWorkerRole,
  directiveSummaryData,
  evaluateClaimPriorityNotice,
  evaluatePolicyPriorityGate,
  formatDirectiveBanner,
  loadLaunchDirective,
} from '../lib/directive.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')

function runCli(cwd, args) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ENG_CLAIMS: 'off', ENG_CLAIMS_MODE: '' },
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

test('ENG-25-AGY2: detectWorkerRole 精准识别 agy2 且不回归 agy1/swarm/dot/general', () => {
  assert.equal(detectWorkerRole({ actor: 'gemini:agy2', agent: '', branch: 'main' }), 'agy2')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: 'agy2', branch: 'main' }), 'agy2')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: 'agy2-w3', branch: 'main' }), 'agy2')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: '', branch: 'agent/agy2-www-visual-unify' }), 'agy2')

  // 既有角色保持不变
  assert.equal(detectWorkerRole({ actor: 'gemini:agy1', agent: '', branch: 'main' }), 'agy1')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: '', branch: 'agent/agy1-demo' }), 'agy1')
  assert.equal(detectWorkerRole({ actor: 'gemini:swarm', agent: '', branch: 'main' }), 'swarm')
  assert.equal(detectWorkerRole({ actor: 'codex:dot4', agent: 'dot4', branch: 'agent/dot4-x' }), 'dot')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: 'gemini-supervisor', branch: 'main' }), 'general')
})

test('ENG-25-AGY2: launch-directive.json 与 agy2-ui-frontend-brief.md 完整提供 UI 前端作战令与防撞车边界', () => {
  const directive = loadLaunchDirective(ROOT)
  assert.ok(directive)
  assert.ok(directive.roles?.agy2, 'launch-directive.json 必须包含 roles.agy2')
  assert.equal(directive.roles.agy2.brief, 'docs/engineering/agents/agy2-ui-frontend-brief.md')

  const banner = formatDirectiveBanner(directive, { role: 'agy2' })
  assert.match(banner, /agy2/)
  assert.match(banner, /agy2-ui-frontend-brief\.md/)
  assert.match(banner, /apps\/www|apps\/ops|apps\/admin/)
  assert.match(banner, /LAUNCH-P0-ADMIN-CORE-WIRING/)

  const summary = directiveSummaryData(directive, 'agy2')
  assert.equal(summary.role, 'agy2')
  assert.equal(summary.brief, 'docs/engineering/agents/agy2-ui-frontend-brief.md')
  assert.ok(summary.whitelist.includes('LAUNCH-P0-ADMIN-CORE-WIRING'))

  const briefPath = path.join(ROOT, 'docs', 'engineering', 'agents', 'agy2-ui-frontend-brief.md')
  assert.equal(fs.existsSync(briefPath), true, '缺少 docs/engineering/agents/agy2-ui-frontend-brief.md')
  const brief = fs.readFileSync(briefPath, 'utf8')
  assert.match(brief, /DESIGN-STANDARD-UNIFY-2026-12-11\.md/)
  assert.match(brief, /tools\/dev\/mwg\.mjs/)
  assert.match(brief, /agent\/agy2-/)
  assert.match(brief, /apps\/www/)
  assert.match(brief, /apps\/ops/)
  assert.match(brief, /apps\/admin/)
  assert.match(brief, /\.eng\/inbox\//)
  assert.match(brief, /P0 > P1 > P2/)
})

test('ENG-25-AGY2: 档位 A P0 硬门禁与 CLI 优先级纠偏对 agy2 生效（放行 P0/P1/XR/特批，拦截 P2/P3）', () => {
  const directive = loadLaunchDirective(ROOT)
  const stateTasks = {
    'LAUNCH-P0-ADMIN-CORE-WIRING': { id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' },
    'ADM-EDITOR-AUTOSAVE-PENDING': { id: 'ADM-EDITOR-AUTOSAVE-PENDING', priority: 'P1', status: 'ready' },
    'MINOR-UI-P2': { id: 'MINOR-UI-P2', priority: 'P2', status: 'ready' },
    'XR-DEMO-UI': { id: 'XR-DEMO-UI', priority: 'P2', status: 'ready' },
  }

  const p2Blocked = evaluatePolicyPriorityGate({
    directive,
    headRef: 'agent/agy2-minor-ui-p2',
    taskIds: ['MINOR-UI-P2'],
    stateTasks,
  })
  assert.equal(p2Blocked.length, 1)
  assert.match(p2Blocked[0], /P0 硬门禁/)
  assert.match(p2Blocked[0], /agy2/)
  assert.match(p2Blocked[0], /agy2-ui-frontend-brief\.md/)
  assert.match(p2Blocked[0], /LAUNCH-P0-ADMIN-CORE-WIRING/)

  // P0 / P1 / XR / agents:manual 放行
  assert.deepEqual(
    evaluatePolicyPriorityGate({ directive, headRef: 'agent/agy2-adm-editor', taskIds: ['ADM-EDITOR-AUTOSAVE-PENDING'], stateTasks }),
    [],
  )
  assert.deepEqual(
    evaluatePolicyPriorityGate({ directive, headRef: 'agent/agy2-xr-demo-ui', taskIds: ['XR-DEMO-UI'], stateTasks }),
    [],
  )
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/agy2-minor-ui-p2',
      taskIds: ['MINOR-UI-P2'],
      stateTasks,
      manualBy: 'zscnyirui-code',
      owners: ['zscnyirui-code'],
    }),
    [],
  )

  // claim 纠偏提示对 agy2 生效
  const warnP2 = evaluateClaimPriorityNotice(directive, {
    role: 'agy2',
    task: { id: 'MINOR-UI-P2', priority: 'P2' },
    openP0Tasks: [{ id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' }],
  })
  assert.equal(warnP2.warn, true)
  assert.match(warnP2.text, /agy2/)

  // CLI next 端到端验证 agy2 自动下发专属作战令
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng25-agy2-cli-'))
  try {
    fs.mkdirSync(path.join(dir, '.eng', 'runtime'), { recursive: true })
    assert.equal(runCli(dir, ['init', '--name', 'Demo', '--project-id', 'demo', '--actor', 'gemini']).status, 0)
    const target = path.join(dir, DIRECTIVE_REL_PATH)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(ROOT, DIRECTIVE_REL_PATH), target)

    const nextOut = runCli(dir, ['--actor', 'gemini:agy2', 'next', '--local', '--json'])
    assert.equal(nextOut.status, 0, nextOut.stderr)
    const parsed = JSON.parse(nextOut.stdout)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.data.directive?.role, 'agy2')
    assert.equal(parsed.data.directive?.brief, 'docs/engineering/agents/agy2-ui-frontend-brief.md')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
