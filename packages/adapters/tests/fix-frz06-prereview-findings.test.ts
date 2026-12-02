// FIX-FRZ-06 安全预审补充反例（J2-03 独立验收测试，测试作者不负责实现，实现者不得修改本文件）。
// 依据：FIX-FRZ-06 首轮修复后的安全预审发现（停用覆盖面不全、沙盒工厂缺档位守卫）。
//
// 实现者需遵守的接口约定（本文件按此断言）：
//  G. 停用覆盖全部对外写操作：租户经 orchestrator.suspendAll(t) 或对应适配器 suspendTenant(t) 停用后，下列方法对该租户
//     一律抛 AppError('forbidden')，且不留下任何副作用（停用期间的幂等键在恢复后首次调用仍为 deduplicated: false，
//     对象/路由/域名申请不落库）：
//       modelGateway.completeChat、modelGateway.issueTenantVirtualKey
//       notification.triggerWorkflow
//       workflow.triggerTask、workflow.approveRun
//       inbox.openConversation、inbox.appendMessage
//       storage.putObject、edgeKv.putRoute、customDomain.requestHostnameSsl
//     orchestrator.resumeAll(t) / 适配器 resumeTenant(t) 后恢复可用；其他租户始终不受影响。
//  H. 沙盒工厂自带档位守卫（与 createSandboxPaymentAdapter 一致）：
//       createSandboxMailAdapter(opts?: { profile?: AppProfile })
//       createSandboxSocialAdapter(opts?: { profile?: AppProfile })
//       createSandboxKybAdapter(opts?: { profile?: AppProfile })
//       createSandboxCustomDomainAdapter(opts?: { profile?: AppProfile })
//     profile 缺省时按 process.env.APP_PROFILE 解析；production 下抛 AppError('precondition_failed')；local 下可用。

import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSandboxCustomDomainAdapter } from '../src/auth-storage-edge.ts'
import { createAdapterSuite } from '../src/index.ts'
import { createSandboxKybAdapter, createSandboxMailAdapter, createSandboxSocialAdapter } from '../src/mail-payment-social-kyb.ts'

const TEST_SIGNING_SECRET = 'test-fixfrz06-prereview-signing'

type Suite = ReturnType<typeof createAdapterSuite>

async function captureError(action: () => unknown): Promise<unknown> {
  try {
    await action()
  } catch (err) {
    return err
  }
  return undefined
}

async function expectAppErrorCode(action: () => unknown, codes: readonly string[], label?: string): Promise<void> {
  const err = await captureError(action)
  expect(err, `${label ?? ''} 应抛 AppError(${codes.join('|')})`).toBeInstanceOf(AppError)
  expect(codes, label).toContain((err as AppError).code)
}

function localSuite(): Suite {
  return createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
}

let savedProfile: string | undefined
let hadProfile = false

beforeEach(() => {
  hadProfile = Object.hasOwn(process.env, 'APP_PROFILE')
  savedProfile = process.env.APP_PROFILE
})

afterEach(() => {
  if (hadProfile) {
    process.env.APP_PROFILE = savedProfile
  } else {
    delete process.env.APP_PROFILE
  }
})

/** 构造某租户的全部写操作；k 用于区分幂等键与路径，便于验证“停用期间不落副作用” */
function writeOps(suite: Suite, tenantId: string, k: string, pre: { conversationId: string; runId: string }) {
  return {
    completeChat: () =>
      suite.modelGateway.completeChat({
        tenantId,
        taskKey: `task-${k}`,
        primaryModel: 'primary-m',
        fallbackModel: 'fallback-m',
        dataLevel: 'INTERNAL',
        promptText: 'hello world',
      }),
    issueTenantVirtualKey: () => suite.modelGateway.issueTenantVirtualKey({ tenantId, monthlyBudgetMinor: 1000, idempotencyKey: `vk-${k}` }),
    triggerWorkflow: () =>
      suite.notification.triggerWorkflow({
        tenantId,
        eventKey: 'inquiry.created',
        recipient: 'owner@example.com',
        channel: 'EMAIL',
        idempotencyKey: `nt-${k}`,
      }),
    triggerTask: () => suite.workflow.triggerTask({ tenantId, workflowKey: 'site.publish', payload: { k }, idempotencyKey: `wf-${k}` }),
    approveRun: () => suite.workflow.approveRun({ tenantId, runId: pre.runId, approvedByUserId: 'u-approver' }),
    openConversation: () => suite.inbox.openConversation({ tenantId, channel: 'WEB', buyerHandle: `buyer-${k}`, idempotencyKey: `cv-${k}` }),
    appendMessage: () =>
      suite.inbox.appendMessage({ tenantId, conversationId: pre.conversationId, sender: 'AGENT', body: 'hi', idempotencyKey: `msg-${k}` }),
    putObject: () => suite.storage.putObject({ tenantId, path: `assets/${k}.txt`, body: 'payload', contentType: 'text/plain' }),
    putRoute: () =>
      suite.edgeKv.putRoute({ hostname: `${k}.${tenantId}.example.com`, tenantId, releaseId: `rel-${k}`, storagePrefix: `${tenantId}/rel-${k}/` }),
    requestHostnameSsl: () => suite.customDomain.requestHostnameSsl({ tenantId, hostname: `shop-${k}.${tenantId}.example.com` }),
  }
}

type OpName = keyof ReturnType<typeof writeOps>
const OP_NAMES: readonly OpName[] = [
  'completeChat',
  'issueTenantVirtualKey',
  'triggerWorkflow',
  'triggerTask',
  'approveRun',
  'openConversation',
  'appendMessage',
  'putObject',
  'putRoute',
  'requestHostnameSsl',
]

/** 停用前先建好会话与待审批运行（approveRun / appendMessage 需要既有对象） */
async function prepare(suite: Suite, tenantId: string) {
  await suite.orchestrator.provisionAll(tenantId, `prov-${tenantId}`)
  const conv = await suite.inbox.openConversation({ tenantId, channel: 'WEB', buyerHandle: 'buyer-pre', idempotencyKey: 'cv-pre' })
  const run = await suite.workflow.triggerTask({
    tenantId,
    workflowKey: 'social.publish',
    payload: {},
    requiresApproval: true,
    idempotencyKey: 'wf-pre',
  })
  expect(run.status).toBe('WAITING_APPROVAL')
  return { conversationId: conv.conversationId, runId: run.runId }
}

describe('G · orchestrator.suspendAll 后全部写操作失败关闭', () => {
  for (const op of OP_NAMES) {
    it(`suspendAll 后 ${op} 抛 forbidden；对照租户可用`, async () => {
      const suite = localSuite()
      const preA = await prepare(suite, 't-pr-a')
      const preB = await prepare(suite, 't-pr-b')
      await suite.orchestrator.suspendAll('t-pr-a')

      await expectAppErrorCode(writeOps(suite, 't-pr-a', 'x1', preA)[op], ['forbidden'], op)
      // 对照：其他租户不受影响
      expect(await captureError(writeOps(suite, 't-pr-b', 'x1', preB)[op]), `${op} 对照租户`).toBeUndefined()
    })
  }

  it('resumeAll 后全部写操作恢复可用', async () => {
    const suite = localSuite()
    const pre = await prepare(suite, 't-pr-r')
    await suite.orchestrator.suspendAll('t-pr-r')
    await suite.orchestrator.resumeAll('t-pr-r')
    const ops = writeOps(suite, 't-pr-r', 'r1', pre)
    for (const op of OP_NAMES) {
      const err = await captureError(ops[op])
      expect(err, `${op} 恢复后应可用`).toBeUndefined()
    }
  })
})

describe('G · 停用期间重放多次不留副作用，恢复后只生效一次', () => {
  it('幂等写操作停用期间重放 3 次全部 forbidden，恢复后同幂等键首次调用 deduplicated=false，再次为 true', async () => {
    const suite = localSuite()
    const pre = await prepare(suite, 't-pr-idem')
    await suite.orchestrator.suspendAll('t-pr-idem')
    const ops = writeOps(suite, 't-pr-idem', 'i1', pre)
    const idemOps = ['issueTenantVirtualKey', 'triggerWorkflow', 'triggerTask', 'openConversation', 'appendMessage'] as const
    for (let i = 0; i < 3; i += 1) {
      for (const op of idemOps) {
        await expectAppErrorCode(ops[op], ['forbidden'], `${op}#${i}`)
      }
    }
    await suite.orchestrator.resumeAll('t-pr-idem')
    for (const op of idemOps) {
      const first = (await ops[op]()) as { deduplicated: boolean }
      expect(first.deduplicated, `${op} 停用期间不得登记幂等键`).toBe(false)
      const second = (await ops[op]()) as { deduplicated: boolean }
      expect(second.deduplicated, `${op} 恢复后重放只生效一次`).toBe(true)
    }
  })

  it('停用期间 approveRun 不改变运行状态；completeChat 不记账；putObject/putRoute/requestHostnameSsl 不落库', async () => {
    const suite = localSuite()
    const pre = await prepare(suite, 't-pr-se')
    const callsBefore = suite.modelGateway.listTenantCalls('t-pr-se').length
    await suite.orchestrator.suspendAll('t-pr-se')
    const ops = writeOps(suite, 't-pr-se', 's1', pre)
    for (const op of OP_NAMES) {
      await captureError(ops[op])
    }
    await suite.orchestrator.resumeAll('t-pr-se')

    const run = suite.workflow.listRuns('t-pr-se').find((r) => r.runId === pre.runId)
    expect(run?.status).toBe('WAITING_APPROVAL')
    expect(suite.modelGateway.listTenantCalls('t-pr-se').length).toBe(callsBefore)
    const conv = suite.inbox.listConversations('t-pr-se')
    expect(conv.map((c) => c.buyerHandle)).toEqual(['buyer-pre'])
    expect(conv[0]?.messageCount).toBe(0)
    expect(await suite.storage.getObject({ tenantId: 't-pr-se', path: 'assets/s1.txt' })).toBeNull()
    expect(await suite.edgeKv.resolveHost('s1.t-pr-se.example.com')).toBeNull()
    const exported = await suite.customDomain.exportTenantData('t-pr-se')
    expect(exported.records).toHaveLength(0)
  })
})

describe('G · 单个适配器 suspendTenant / resumeTenant', () => {
  it('各适配器 suspendTenant 后对应写操作抛 forbidden，resumeTenant 后可用，对照租户不受影响', async () => {
    const suite = localSuite()
    const preA = await prepare(suite, 't-pa-a')
    const preB = await prepare(suite, 't-pa-b')
    const owners: Record<OpName, { suspendTenant(t: string): Promise<void>; resumeTenant?: (t: string) => Promise<void> }> = {
      completeChat: suite.modelGateway,
      issueTenantVirtualKey: suite.modelGateway,
      triggerWorkflow: suite.notification,
      triggerTask: suite.workflow,
      approveRun: suite.workflow,
      openConversation: suite.inbox,
      appendMessage: suite.inbox,
      putObject: suite.storage,
      putRoute: suite.edgeKv,
      requestHostnameSsl: suite.customDomain,
    }
    let n = 0
    for (const op of OP_NAMES) {
      n += 1
      const adapter = owners[op]
      await adapter.suspendTenant('t-pa-a')
      await expectAppErrorCode(writeOps(suite, 't-pa-a', `p${n}`, preA)[op], ['forbidden'], `${op} 单适配器停用`)
      expect(await captureError(writeOps(suite, 't-pa-b', `p${n}`, preB)[op]), `${op} 对照租户`).toBeUndefined()
      await adapter.resumeTenant!('t-pa-a')
      expect(await captureError(writeOps(suite, 't-pa-a', `q${n}`, preA)[op]), `${op} 恢复后`).toBeUndefined()
    }
  })
})

describe('H · 沙盒工厂在 production 档位失败关闭', () => {
  type Factory = (opts?: { profile?: 'local' | 'staging' | 'production' }) => unknown
  const factories: ReadonlyArray<[string, Factory]> = [
    ['createSandboxMailAdapter', createSandboxMailAdapter as unknown as Factory],
    ['createSandboxSocialAdapter', createSandboxSocialAdapter as unknown as Factory],
    ['createSandboxKybAdapter', createSandboxKybAdapter as unknown as Factory],
    ['createSandboxCustomDomainAdapter', createSandboxCustomDomainAdapter as unknown as Factory],
  ]

  for (const [name, factory] of factories) {
    it(`${name}({ profile: 'production' }) 抛 precondition_failed`, async () => {
      process.env.APP_PROFILE = 'local'
      await expectAppErrorCode(() => factory({ profile: 'production' }), ['precondition_failed'], name)
    })

    it(`${name}() 在 APP_PROFILE=production 且不传参时抛 precondition_failed`, async () => {
      process.env.APP_PROFILE = 'production'
      await expectAppErrorCode(() => factory(), ['precondition_failed'], name)
    })

    it(`${name} 在 local 档位可用（显式参数与环境变量两种方式）`, () => {
      process.env.APP_PROFILE = 'local'
      expect(factory()).toBeTruthy()
      process.env.APP_PROFILE = 'production'
      expect(factory({ profile: 'local' })).toBeTruthy()
    })
  }
})
