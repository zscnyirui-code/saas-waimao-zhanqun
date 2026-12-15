import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluatePolicyPriorityGate, loadLaunchDirective } from '../lib/directive.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')

test('ENG-25 policy P0 gate: agy1 与 swarm 在本工位 P0 未清零时硬拦截 P2/P3，放行 P0/P1/XR/dot/特批', () => {
  const directive = loadLaunchDirective(ROOT)
  assert.ok(directive)

  const stateTasks = {
    'LAUNCH-P0-ADMIN-CORE-WIRING': { id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' },
    'LAUNCH-P0-INQUIRY-WORKER-PG': { id: 'LAUNCH-P0-INQUIRY-WORKER-PG', priority: 'P0', status: 'ready' },
    'LAUNCH-P0-PUBLISH-ATOMIC-EDGE': { id: 'LAUNCH-P0-PUBLISH-ATOMIC-EDGE', priority: 'P0', status: 'ready' },
    'LAUNCH-P0-TESTSERVER-STOREFRONT': { id: 'LAUNCH-P0-TESTSERVER-STOREFRONT', priority: 'P0', status: 'ready' },
    'LAUNCH-REAL-PG-E2E': { id: 'LAUNCH-REAL-PG-E2E', priority: 'P0', status: 'ready' },
    'CORE-P1-TASK': { id: 'CORE-P1-TASK', priority: 'P1', status: 'ready' },
    'MINOR-P2-TASK': { id: 'MINOR-P2-TASK', priority: 'P2', status: 'ready' },
    'TRIVIAL-P3-TASK': { id: 'TRIVIAL-P3-TASK', priority: 'P3', status: 'ready' },
    'XR-DEMO-TASK': { id: 'XR-DEMO-TASK', priority: 'P2', status: 'ready' },
  }

  // 1) agy1 提交 P2：必须硬拦截，且给出切 carbon 蜂群与白名单 P0 指引
  const agyP2 = evaluatePolicyPriorityGate({
    directive,
    headRef: 'agent/agy1-minor-p2-task',
    taskIds: ['MINOR-P2-TASK'],
    stateTasks,
    manualBy: null,
    owners: ['zscnyirui-code'],
  })
  assert.equal(agyP2.length, 1)
  assert.match(agyP2[0], /P0 硬门禁/)
  assert.match(agyP2[0], /carbon/)
  assert.match(agyP2[0], /LAUNCH-P0-ADMIN-CORE-WIRING/)

  // 2) swarm 提交 P3：必须硬拦截，且给出 swarm 专属 P0 白名单
  const swarmP3 = evaluatePolicyPriorityGate({
    directive,
    headRef: 'agent/swarm-a-trivial-p3-task',
    taskIds: ['TRIVIAL-P3-TASK'],
    stateTasks,
    manualBy: null,
    owners: ['zscnyirui-code'],
  })
  assert.equal(swarmP3.length, 1)
  assert.match(swarmP3[0], /P0 硬门禁/)
  assert.match(swarmP3[0], /LAUNCH-P0-INQUIRY-WORKER-PG/)

  // 3) agy1 提交 P0 / P1 / XR：全部放行
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/agy1-launch-p0-admin-core-wiring',
      taskIds: ['LAUNCH-P0-ADMIN-CORE-WIRING'],
      stateTasks,
    }),
    [],
  )
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/agy1-core-p1-task',
      taskIds: ['CORE-P1-TASK'],
      stateTasks,
    }),
    [],
  )
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/swarm-b-xr-demo-task',
      taskIds: ['XR-DEMO-TASK'],
      stateTasks,
    }),
    [],
  )

  // 4) dot1-dot5 提交 P2/P3：照常放行
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/dot2-minor-p2-task',
      taskIds: ['MINOR-P2-TASK'],
      stateTasks,
    }),
    [],
  )

  // 5) 有效 agents:manual 特批：放行
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/agy1-minor-p2-task',
      taskIds: ['MINOR-P2-TASK'],
      stateTasks,
      manualBy: 'zscnyirui-code',
      owners: ['zscnyirui-code'],
    }),
    [],
  )

  // 6) agy1 专属 P0 白名单清零后自动解封
  const clearedTasks = {
    ...stateTasks,
    'LAUNCH-P0-ADMIN-CORE-WIRING': { id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'completed' },
  }
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/agy1-minor-p2-task',
      taskIds: ['MINOR-P2-TASK'],
      stateTasks: clearedTasks,
    }),
    [],
  )

  // 7) 无 directive 时静默放行
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive: null,
      headRef: 'agent/agy1-minor-p2-task',
      taskIds: ['MINOR-P2-TASK'],
      stateTasks,
    }),
    [],
  )

  // 8) 确认 github/cli.mjs 已接入 evaluatePolicyPriorityGate
  const ghCli = fs.readFileSync(path.join(ROOT, 'tools', 'eng', 'github', 'cli.mjs'), 'utf8')
  assert.match(ghCli, /evaluatePolicyPriorityGate/)
  assert.match(ghCli, /DIRECTIVE_REL_PATH/)
})
