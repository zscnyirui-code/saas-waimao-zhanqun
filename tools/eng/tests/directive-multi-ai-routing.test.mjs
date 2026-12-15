// ENG-27-DIRECTIVE-MULTI-AI-ROUTING（J2-03 测试先行）：验证多路扩容 Gemini carbon 蜂群（agy3..agyN / swarm2..swarmN / claude）的角色识别、专属作战令与档位 A P0 硬门禁。
import assert from 'node:assert/strict'
import test from 'node:test'
import { detectWorkerRole, evaluateClaimPriorityNotice, evaluatePolicyPriorityGate, formatDirectiveBanner } from '../lib/directive.mjs'

test('ENG-27: detectWorkerRole 精准区分 agy1、agy2、agy3..agyN、swarm2..N、claude、dot 与新进通用 AI', () => {
  assert.equal(detectWorkerRole({ actor: 'gemini:agy1', branch: 'agent/agy1-demo' }), 'agy1')
  assert.equal(detectWorkerRole({ actor: 'gemini:agy2', branch: 'agent/agy2-demo' }), 'agy2')
  assert.equal(detectWorkerRole({ actor: 'gemini:agy3', branch: 'agent/agy3-mobile-loop' }), 'agy3')
  assert.equal(detectWorkerRole({ agent: 'agy4-w2', branch: 'main' }), 'agy4')
  assert.equal(detectWorkerRole({ branch: 'agent/agy12-ops-wiring' }), 'agy12')

  assert.equal(detectWorkerRole({ branch: 'agent/swarm-a-worker' }), 'swarm')
  assert.equal(detectWorkerRole({ branch: 'agent/swarm2-worker' }), 'swarm')
  assert.equal(detectWorkerRole({ actor: 'gemini:swarm3', branch: 'main' }), 'swarm')

  assert.equal(detectWorkerRole({ branch: 'claude/fix-ops-db' }), 'claude')
  assert.equal(detectWorkerRole({ actor: 'claude-code', branch: 'agent/claude-xr-p0' }), 'claude')

  assert.equal(detectWorkerRole({ actor: 'codex:dot3', branch: 'agent/dot3-i18n' }), 'dot')
  assert.equal(detectWorkerRole({ actor: 'gemini', agent: 'gemini-supervisor', branch: 'main' }), 'general')
})

test('ENG-27: evaluatePolicyPriorityGate 与 evaluateClaimPriorityNotice 对新扩容 agy3..N / swarm2+ / claude 生效，不漏放 P2/P3', () => {
  const directive = {
    schema: 1,
    version: '2026-12-15-multi-ai',
    launch_p0_whitelist: [
      { id: 'LAUNCH-P0-ADMIN-CORE-WIRING', owner: 'agy1', title: '商户后台真库接线' },
      { id: 'LAUNCH-P0-INQUIRY-WORKER-PG', owner: 'swarm', title: '买家站询盘真库闭环' },
    ],
    roles: {
      agy3: {
        label: 'agy3（移动与官网蜂群）',
        model_mode: 'carbon 模型 + 蜂群模式（并发无限制）',
        brief: 'docs/engineering/agents/new-ai-onboarding-and-swarm-matrix.md',
        instructions: ['主攻移动端与官网 P0/P1'],
      },
      general: {
        label: '新进 AI 通用蜂群',
        model_mode: 'carbon 模型 + 蜂群模式（并发无限制）',
      },
    },
  }
  const stateTasks = {
    'LAUNCH-P0-ADMIN-CORE-WIRING': { id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' },
    'LAUNCH-P0-INQUIRY-WORKER-PG': { id: 'LAUNCH-P0-INQUIRY-WORKER-PG', priority: 'P0', status: 'ready' },
    'CORE-P1': { id: 'CORE-P1', priority: 'P1', status: 'ready' },
    'MINOR-P2': { id: 'MINOR-P2', priority: 'P2', status: 'ready' },
    'XR-LAUNCH-P0-ADMIN-CORE-WIRING': { id: 'XR-LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' },
  }

  // agy3 与 swarm2 提交 P2 均被档位 A 门禁拦截（修复前 swarm2 会漏判为 general 绕过门禁，agy3 会误报为 agy1）
  const agy3Blocked = evaluatePolicyPriorityGate({
    directive,
    headRef: 'agent/agy3-minor-p2',
    taskIds: ['MINOR-P2'],
    stateTasks,
  })
  assert.equal(agy3Blocked.length, 1)
  assert.match(agy3Blocked[0], /P0 硬门禁/)
  assert.match(agy3Blocked[0], /agy3/)

  const swarm2Blocked = evaluatePolicyPriorityGate({
    directive,
    headRef: 'agent/swarm2-minor-p2',
    taskIds: ['MINOR-P2'],
    stateTasks,
  })
  assert.equal(swarm2Blocked.length, 1)
  assert.match(swarm2Blocked[0], /P0 硬门禁/)
  assert.match(swarm2Blocked[0], /swarm/)

  // P1 与 XR-* 正常放行
  assert.deepEqual(evaluatePolicyPriorityGate({ directive, headRef: 'agent/agy3-core-p1', taskIds: ['CORE-P1'], stateTasks }), [])
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/agy3-xr-launch',
      taskIds: ['XR-LAUNCH-P0-ADMIN-CORE-WIRING'],
      stateTasks,
    }),
    [],
  )

  const banner = formatDirectiveBanner(directive, { role: 'agy3' })
  assert.match(banner, /agy3/)
  assert.match(banner, /并发无限制/)

  const notice = evaluateClaimPriorityNotice(directive, {
    role: 'agy3',
    task: { id: 'MINOR-P2', priority: 'P2' },
    openP0Tasks: [{ id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' }],
  })
  assert.equal(notice.warn, true)
  assert.match(notice.text, /agy3/)
})
