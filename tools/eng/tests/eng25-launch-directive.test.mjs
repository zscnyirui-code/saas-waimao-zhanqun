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
  evaluateClaimPriorityNotice,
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

function makeTempProject({ withDirective = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng25-directive-'))
  fs.mkdirSync(path.join(dir, '.eng', 'runtime'), { recursive: true })
  const initRes = runCli(dir, ['init', '--name', 'Demo', '--project-id', 'demo', '--actor', 'gemini'])
  assert.equal(initRes.status, 0, initRes.stderr)
  const addP0 = runCli(dir, [
    'task',
    'add',
    '--id',
    'LAUNCH-P0-ADMIN-CORE-WIRING',
    '--title',
    '商户后台核心页接真库 API',
    '--priority',
    'P0',
    '--actor',
    'gemini',
  ])
  assert.equal(addP0.status, 0, addP0.stderr)
  const addP2 = runCli(dir, ['task', 'add', '--id', 'MINOR-P2-TASK', '--title', '低优先级边角文案微调', '--priority', 'P2', '--actor', 'gemini'])
  assert.equal(addP2.status, 0, addP2.stderr)
  if (withDirective) {
    const target = path.join(dir, DIRECTIVE_REL_PATH)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(ROOT, DIRECTIVE_REL_PATH), target)
  }
  return dir
}

test('ENG-25 directive: 纯函数角色识别、横幅渲染与 P0 优先级纠偏判定', () => {
  const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng25-missing-'))
  try {
    assert.equal(loadLaunchDirective(missingDir), null)
  } finally {
    fs.rmSync(missingDir, { recursive: true, force: true })
  }

  const directive = loadLaunchDirective(ROOT)
  assert.ok(directive, '仓库必须存在合法的 launch-directive.json')
  assert.equal(typeof directive.version, 'string')
  assert.ok(Array.isArray(directive.launch_p0_whitelist) && directive.launch_p0_whitelist.length >= 4)

  assert.equal(detectWorkerRole({ actor: 'gemini:agy1', agent: '', branch: 'main' }), 'agy1')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: 'agy1-w2', branch: 'main' }), 'agy1')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: '', branch: 'agent/agy1-demo' }), 'agy1')
  assert.equal(detectWorkerRole({ actor: 'gemini:swarm', agent: '', branch: 'main' }), 'swarm')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: 'swarm-a', branch: 'main' }), 'swarm')
  assert.equal(detectWorkerRole({ actor: 'codex:dot5', agent: 'dot5', branch: 'agent/dot5-x' }), 'dot')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: 'gemini-ctrl', branch: 'main' }), 'general')

  const agyBanner = formatDirectiveBanner(directive, { role: 'agy1' })
  assert.match(agyBanner, /carbon/)
  assert.match(agyBanner, /蜂群/)
  assert.match(agyBanner, /agy1-carbon-swarm-brief\.md/)
  assert.match(agyBanner, /LAUNCH-P0-ADMIN-CORE-WIRING/)

  const swarmBanner = formatDirectiveBanner(directive, { role: 'swarm' })
  assert.match(swarmBanner, /carbon/)
  assert.match(swarmBanner, /LAUNCH-P0-INQUIRY-WORKER-PG/)
  assert.match(swarmBanner, /LAUNCH-P0-PUBLISH-ATOMIC-EDGE/)

  const dotBanner = formatDirectiveBanner(directive, { role: 'dot' })
  assert.match(dotBanner, /低难度/)
  assert.match(dotBanner, /dot5/)

  const openP0 = [{ id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' }]
  const warnAgyP2 = evaluateClaimPriorityNotice(directive, {
    role: 'agy1',
    task: { id: 'MINOR-P2-TASK', priority: 'P2' },
    openP0Tasks: openP0,
  })
  assert.equal(warnAgyP2.warn, true)
  assert.match(warnAgyP2.text, /P0 优先级纠偏/)
  assert.match(warnAgyP2.text, /LAUNCH-P0-ADMIN-CORE-WIRING/)

  const okAgyP0 = evaluateClaimPriorityNotice(directive, {
    role: 'agy1',
    task: { id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0' },
    openP0Tasks: openP0,
  })
  assert.equal(okAgyP0.warn, false)

  const okDotP2 = evaluateClaimPriorityNotice(directive, {
    role: 'dot',
    task: { id: 'MINOR-P2-TASK', priority: 'P2' },
    openP0Tasks: openP0,
  })
  assert.equal(okDotP2.warn, false)
})

test('ENG-25 CLI: 无指令文件时保持静默兼容；有指令文件时 next 与 task claim 自动下发最新作战令', () => {
  const plainDir = makeTempProject({ withDirective: false })
  const guidedDir = makeTempProject({ withDirective: true })
  try {
    const plainNext = runCli(plainDir, ['--actor', 'gemini:agy1', 'next', '--local'])
    assert.equal(plainNext.status, 0, plainNext.stderr)
    assert.doesNotMatch(plainNext.stdout, /总控作战令/)

    const plainNextJson = JSON.parse(runCli(plainDir, ['--actor', 'gemini:agy1', 'next', '--local', '--json']).stdout)
    assert.equal(plainNextJson.ok, true)
    assert.equal('directive' in plainNextJson.data, false)

    const agyNext = runCli(guidedDir, ['--actor', 'gemini:agy1', 'next', '--local'])
    assert.equal(agyNext.status, 0, agyNext.stderr)
    assert.match(agyNext.stdout, /总控作战令/)
    assert.match(agyNext.stdout, /carbon/)
    assert.match(agyNext.stdout, /蜂群/)
    assert.match(agyNext.stdout, /agy1-carbon-swarm-brief\.md/)

    const agyNextJson = JSON.parse(runCli(guidedDir, ['--actor', 'gemini:agy1', 'next', '--local', '--json']).stdout)
    assert.equal(agyNextJson.ok, true)
    assert.equal(agyNextJson.data.directive?.role, 'agy1')

    const agyClaimP2 = runCli(guidedDir, ['--actor', 'gemini:agy1', 'task', 'claim', 'MINOR-P2-TASK', '--agent', 'agy1', '--no-remote-claim'])
    assert.equal(agyClaimP2.status, 0, agyClaimP2.stderr)
    assert.match(agyClaimP2.stdout, /P0 优先级纠偏/)
    assert.match(agyClaimP2.stdout, /LAUNCH-P0-ADMIN-CORE-WIRING/)

    const agyClaimP0 = runCli(guidedDir, [
      '--actor',
      'gemini:agy1',
      'task',
      'claim',
      'LAUNCH-P0-ADMIN-CORE-WIRING',
      '--agent',
      'agy1',
      '--no-remote-claim',
    ])
    assert.equal(agyClaimP0.status, 0, agyClaimP0.stderr)
    assert.doesNotMatch(agyClaimP0.stdout, /P0 优先级纠偏/)
    assert.match(agyClaimP0.stdout, /总控作战令/)
  } finally {
    fs.rmSync(plainDir, { recursive: true, force: true })
    fs.rmSync(guidedDir, { recursive: true, force: true })
  }
})

test('ENG-25 docs: agy1 / swarm / dot 三份手册与 HANDOVER 顶部交接区段齐备合规', () => {
  const agyBrief = fs.readFileSync(path.join(ROOT, 'docs', 'engineering', 'agents', 'agy1-carbon-swarm-brief.md'), 'utf8')
  assert.match(agyBrief, /carbon/)
  assert.match(agyBrief, /蜂群/)
  assert.match(agyBrief, /P0 > P1 > P2/)
  assert.match(agyBrief, /LAUNCH-P0-ADMIN-CORE-WIRING/)

  const swarmBrief = fs.readFileSync(path.join(ROOT, 'docs', 'engineering', 'agents', 'gemini-swarm-brief.md'), 'utf8')
  assert.match(swarmBrief, /LAUNCH-P0-INQUIRY-WORKER-PG/)
  assert.match(swarmBrief, /LAUNCH-P0-PUBLISH-ATOMIC-EDGE/)
  assert.match(swarmBrief, /agy1-carbon-swarm-brief\.md/)

  const dotBrief = fs.readFileSync(path.join(ROOT, 'docs', 'engineering', 'agents', 'dot-fleet-briefs.md'), 'utf8')
  assert.match(dotBrief, /低难度/)
  assert.match(dotBrief, /agy1-carbon-swarm-brief\.md/)
  assert.match(dotBrief, /P0 > P1 > P2/)

  const handover = fs.readFileSync(path.join(ROOT, 'HANDOVER.md'), 'utf8')
  const firstHeading = handover.indexOf('\n## ')
  assert.ok(firstHeading > 0, 'HANDOVER.md 应包含首个二级标题区段')
  const rest = handover.slice(firstHeading + 1)
  const nextHeading = rest.indexOf('\n## ')
  const topSection = nextHeading > 0 ? rest.slice(0, nextHeading) : rest
  const nonEmptyLines = topSection
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  assert.ok(nonEmptyLines.length <= 15, `HANDOVER.md 顶部区段不得超过 15 行（当前 ${nonEmptyLines.length} 行）`)
  assert.match(topSection, /暂停新 PKG 批次，先打通关键路径/)
  assert.match(topSection, /agy1/)
  assert.match(topSection, /swarm/)
})
