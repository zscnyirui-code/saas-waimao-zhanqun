// FU-C3-PUCK-D-GW 第一批验收（规格 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md §12 A 装配与路由、B 余额与落账、C 租户隔离；
// 另含 §3、§6.2、§6.3 的存储层细节）。由非实现方编写并锁定，实现者不得修改。
//
// 被测入口：apps/admin/src/server/model-gateway.ts 的 createSessionModelGateway（注入假传输，不经环境变量），
// 以及 @platform/db-repositories/model-gateway-store 的 createSqlGatewayRuntimeStore（直接调 loadSnapshot / recordCall）。
// 假传输记录每次收到的请求；这不是真实模型集成。数据库只在 PGlite 上跑，未在真实 PostgreSQL 上验证，也验证不了并发。
//
// 假设（规格没写死的地方）：
// - 端点评估分 score、threshold 用整百分比的小数（0.87、0.8），换算成 87、80，不涉及取整方式。
// - “余额不够这一笔”时 model_call.status 按调用结果填（模型成功即 'OK'），error_code = 'insufficient_balance'。
// - 会话用户不是在任成员时 invoke 被拒，只断言被拒、传输 0 调用、没有新行，不断言错误类型。
// - 结构化输出三次都不合格时 model_call.error_code = 'validation_failed'。
// - 汇率取“钱包币种、effective_date 不晚于 UTC 当日的最新一行”，当日有行就取当日。
// - loadSnapshot 返回的 endpoints 至少包含已定价的端点；evaluation 里的 score/threshold 是 0–100 的整数。
// - recordCall 第二次（同一条记录）抛 AppError('idempotency_conflict')。

import { randomUUID } from 'node:crypto'
import { applyMarkup, type ModelRequest, tokenCostMicros } from '@platform/core'
import type { Db } from '@platform/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ALL_OVERSEAS,
  addUser,
  ceilFx,
  chooseRestricted,
  createWorld,
  credit,
  DEFAULT_TENANT_CAP,
  EP_KEYS,
  expectAppError,
  expectRejects,
  fakeTransport,
  fullRows,
  INSTRUCTION_MARK,
  MARKUP_BPS,
  modelCalls,
  OK_OUTPUT,
  OPEN_CHARGED,
  OPEN_RAW,
  PAGE_MARK,
  PROMPT_VERSION,
  REPLY_MARK,
  request,
  revokeConsent,
  seedSpend,
  seedTenant,
  sessionGateway,
  setCap,
  setChoice,
  setEligibility,
  signConsent,
  stateOf,
  type TenantFx,
  type TenantState,
  USAGE,
  usageCharges,
  type World,
} from './fu-c3-puck-d-gw-fixtures.ts'

let w: World

beforeAll(async () => {
  w = await createWorld()
}, 120_000)

afterAll(async () => {
  await w?.close()
})

// ---------------------------------------------------------------- 存储层（动态加载）

interface SqlStore {
  loadSnapshot(input: { taskKey: string; taskCategory: string | null; idempotencyKey: string }): Promise<Record<string, unknown>>
  recordCall(input: { record: Record<string, unknown>; snapshot: Record<string, unknown> }): Promise<{ modelCallId: string; charged: boolean }>
}

async function sqlStore(db: Db, tn: TenantFx): Promise<SqlStore> {
  const m = (await import('@platform/db-repositories/model-gateway-store')) as unknown as {
    createSqlGatewayRuntimeStore?: (db: Db, who: { tenantId: string; userId: string | null; actor: 'MEMBER' }) => SqlStore
  }
  if (typeof m.createSqlGatewayRuntimeStore !== 'function') throw new Error('model-gateway-store 没有导出 createSqlGatewayRuntimeStore')
  return m.createSqlGatewayRuntimeStore(db, { tenantId: tn.tenantId, userId: tn.userId, actor: 'MEMBER' })
}

// ---------------------------------------------------------------- 工具

async function invoke(tn: TenantFx, over: Partial<ModelRequest> = {}, ft = fakeTransport()) {
  const gw = sessionGateway(w, tn.session, ft)
  return { res: await gw.invoke(request(over)), ft }
}

/** 断言失败关闭：抛指定错误码、传输 0 调用、不产生调用记录、余额与流水不变 */
async function expectClosed(tn: TenantFx, code: string, over: Partial<ModelRequest> = {}, world: World = w): Promise<void> {
  const before = await stateOfW(world, tn.tenantId)
  const ft = fakeTransport()
  await expectAppError(sessionGateway(world, tn.session, ft).invoke(request(over)), code)
  expect(ft.calls, '传输层应当 0 调用').toHaveLength(0)
  const after = await stateOfW(world, tn.tenantId)
  expect(after).toEqual(before)
}

const stateOfW = (world: World, tenantId: string): Promise<TenantState> => stateOf(world, tenantId)

const rawOf = (u: { inputTokens: number; outputTokens: number; cachedTokens: number }, p: [number, number, number | null]) =>
  tokenCostMicros(u.inputTokens, p[0]) + tokenCostMicros(u.outputTokens, p[1]) + tokenCostMicros(u.cachedTokens, p[2] ?? p[0])

// ---------------------------------------------------------------- 0. 自检

describe('GW-T0 夹具自检', () => {
  it('价目与成本算式：gwt-open-a 上默认用量原价 2100、商户价 2625', () => {
    expect(rawOf(USAGE, [1_000_000, 2_000_000, 500_000])).toBe(OPEN_RAW)
    expect(applyMarkup(OPEN_RAW, MARKUP_BPS)).toBe(OPEN_CHARGED)
    expect(applyMarkup(OPEN_RAW, 3000)).not.toBe(OPEN_CHARGED)
  })

  it('商户角色看得到生效价目表、默认上限，看不到全平台总闸', async () => {
    const a = await seedTenant(w)
    const r = await w.t.db.asTenant({ ...a.session, actor: 'MEMBER' }, async (tx) => ({
      pl: (await tx.query<{ id: string | null }>(`SELECT a5_price_list_in_effect(now())::text AS id`)).rows[0]?.id,
      caps: (await tx.query<{ scope: string }>(`SELECT scope FROM model_spend_cap`)).rows.map((x) => x.scope),
    }))
    expect(r.pl).toBe(w.priceListId)
    expect(r.caps).toEqual(['PER_TENANT'])
  })
})

// ---------------------------------------------------------------- A. 装配与路由

describe('GW-A1 最小场景 invoke 成功', () => {
  it('假传输被调一次：端点是“标准”预设的主端点、提示词版本 site.patch@3、虚拟密钥是境外那把的 external_key_id', async () => {
    const a = await seedTenant(w)
    const { res, ft } = await invoke(a)
    expect(ft.calls).toHaveLength(1)
    const call = ft.calls[0]!
    expect(call.endpoint.key).toBe(EP_KEYS.open)
    expect(call.promptVersion).toBe(PROMPT_VERSION)
    expect(call.virtualKeyId).toBe(a.osKeyId)
    expect(res.endpointKey).toBe(EP_KEYS.open)
    expect(res.promptVersion).toBe(PROMPT_VERSION)
    expect(res.usedFallback).toBe(false)
    expect(res.output).toEqual(OK_OUTPUT)
  })

  it('境内端点用境内那把密钥', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'cn')
    await signConsent(w, a, ['INTERNAL'])
    const { ft } = await invoke(a)
    expect(ft.calls[0]?.endpoint.key).toBe(EP_KEYS.cn)
    expect(ft.calls[0]?.virtualKeyId).toBe(a.cnKeyId)
  })
})

describe('GW-A2 选型来源', () => {
  it('本租户有 model_choice 时用它', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open2')
    const { res, ft } = await invoke(a)
    expect(ft.calls[0]?.endpoint.key).toBe(EP_KEYS.open2)
    expect(res.endpointKey).toBe(EP_KEYS.open2)
  })

  it('任务键不在映射表里：not_found，传输 0 调用', async () => {
    const a = await seedTenant(w)
    await expectClosed(a, 'not_found', { taskKey: 'inquiry.summarize' })
  })

  it('两处都没有（新库里没有“标准”预设的改站助手行）：not_found，传输 0 调用', async () => {
    const w2 = await createWorld()
    try {
      await w2.q(`DELETE FROM model_preset WHERE preset_key = 'STANDARD' AND task_category = 'SITE_EDIT_ASSISTANT'`)
      const a = await seedTenant(w2)
      await expectClosed(a, 'not_found', {}, w2)
    } finally {
      await w2.close()
    }
  })
})

describe('GW-A3 逐项拿掉运营数据：失败关闭', () => {
  it('没有生效的价目表（只有草稿）：not_found', async () => {
    const w2 = await createWorld({ priceList: 'draft' })
    try {
      const a = await seedTenant(w2)
      await expectClosed(a, 'not_found', {}, w2)
    } finally {
      await w2.close()
    }
  })

  it('价目表已发布但两天后才生效：not_found', async () => {
    const w2 = await createWorld({ priceList: 'future' })
    try {
      const a = await seedTenant(w2)
      await expectClosed(a, 'not_found', {}, w2)
    } finally {
      await w2.close()
    }
  })

  it('主端点在生效价目表里没有价目：not_found', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'noprice')
    await expectClosed(a, 'not_found')
  })

  it('没有任何适用的保护性上限行：budget_exceeded', async () => {
    const w2 = await createWorld({ defaultCap: false })
    try {
      const a = await seedTenant(w2)
      await expectClosed(a, 'budget_exceeded', {}, w2)
      // 别的租户的单独上限不算数
      const b = await seedTenant(w2)
      await setCap(w2, b.tenantId, '*', DEFAULT_TENANT_CAP)
      await expectClosed(a, 'budget_exceeded', {}, w2)
    } finally {
      await w2.close()
    }
  })

  it('site.patch 没有 ACTIVE 提示词（另一个提示词键 site.patch/gwt 生效也不算）：precondition_failed', async () => {
    const w2 = await createWorld({ activePrompt: false })
    try {
      const a = await seedTenant(w2)
      await expectClosed(a, 'precondition_failed', {}, w2)
    } finally {
      await w2.close()
    }
  })

  for (const [name, ep] of [
    ['该类别从没评估过', 'noeval'],
    ['最近一次评估不通过（更早一次通过）', 'faillatest'],
    ['只在别的类别通过了评估', 'othercat'],
  ] as const) {
    it(`主端点${name}且请求带 outputSchema：precondition_failed`, async () => {
      const a = await seedTenant(w)
      await setChoice(w, a.tenantId, ep)
      await expectClosed(a, 'precondition_failed')
    })
  }

  it('评估在运行中（RUNNING）不覆盖更早的通过结论：照常可用', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open2')
    const { ft } = await invoke(a)
    expect(ft.calls).toHaveLength(1)
  })

  it('同一个没评估的端点，请求不带 outputSchema 时可用（证明拒绝原因是结构化输出能力）', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'noeval')
    const ft = fakeTransport(() => ({ rawText: 'plain text', usage: { ...USAGE } }))
    const res = await sessionGateway(w, a.session, ft).invoke(request({ outputSchema: undefined }))
    expect(ft.calls).toHaveLength(1)
    expect(res.endpointKey).toBe(EP_KEYS.noeval)
  })

  it('没有任何虚拟密钥：forbidden', async () => {
    const a = await seedTenant(w, { keys: 'none' })
    await expectClosed(a, 'forbidden')
  })

  it('境外那把密钥 DISABLED：forbidden', async () => {
    const a = await seedTenant(w, { keys: { cn: { status: 'ACTIVE', allowed: [EP_KEYS.cn] }, overseas: { status: 'DISABLED', allowed: ALL_OVERSEAS } } })
    await expectClosed(a, 'forbidden')
  })

  it('主端点不在境外密钥的白名单里：forbidden', async () => {
    const a = await seedTenant(w, {
      keys: { cn: { status: 'ACTIVE', allowed: [EP_KEYS.cn, EP_KEYS.open] }, overseas: { status: 'ACTIVE', allowed: [EP_KEYS.open2] } },
    })
    await expectClosed(a, 'forbidden')
  })

  it('境内端点而境内那把密钥缺失：forbidden', async () => {
    const a = await seedTenant(w, { keys: { cn: null, overseas: { status: 'ACTIVE', allowed: ALL_OVERSEAS } } })
    await setChoice(w, a.tenantId, 'cn')
    await signConsent(w, a, ['INTERNAL'])
    await expectClosed(a, 'forbidden')
  })

  it('端点 enabled = false：precondition_failed', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'off')
    await expectClosed(a, 'precondition_failed')
  })
})

describe('GW-A4 境内处理同意书', () => {
  it('境内端点 + INTERNAL，没有同意书：consent_required', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'cn')
    await expectClosed(a, 'consent_required')
  })

  it('同意书供应商不覆盖该端点：consent_required', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'cn')
    await signConsent(w, a, ['INTERNAL', 'PERSONAL'], ['someoneelse'])
    await expectClosed(a, 'consent_required')
  })

  it('同意书只含 INTERNAL：INTERNAL 通过、PERSONAL 抛 consent_required', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'cn')
    await signConsent(w, a, ['INTERNAL'])
    const { ft } = await invoke(a)
    expect(ft.calls).toHaveLength(1)
    await expectClosed(a, 'consent_required', { dataLevel: 'PERSONAL' })
  })

  it('同意书含 PERSONAL：PERSONAL 通过，调用记录的 data_level 是 PERSONAL', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'cn')
    await signConsent(w, a, ['INTERNAL', 'PERSONAL'])
    const { ft } = await invoke(a, { dataLevel: 'PERSONAL' })
    expect(ft.calls).toHaveLength(1)
    const mc = await modelCalls(w, a.tenantId)
    expect(mc.map((r) => r.data_level)).toEqual(['PERSONAL'])
  })

  it('撤回后下一次请求即被拒（不缓存）', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'cn')
    await signConsent(w, a, ['INTERNAL'])
    const ft = fakeTransport()
    const gw = sessionGateway(w, a.session, ft)
    await gw.invoke(request())
    expect(ft.calls).toHaveLength(1)
    await revokeConsent(w, a)
    await expectAppError(gw.invoke(request()), 'consent_required')
    expect(ft.calls).toHaveLength(1)
  })
})

describe('GW-A5 受限类端点的资格（发起者国家给 VN，在供应商支持名单内）', () => {
  const vn = { initiator: { kind: 'MEMBER' as const, country: 'VN' } }

  it('对照：ELIGIBLE 且复核日在 30 天后，可用（境外密钥）', async () => {
    const a = await seedTenant(w)
    await chooseRestricted(w, a.tenantId)
    const { res, ft } = await invoke(a, vn)
    expect(res.endpointKey).toBe(EP_KEYS.rv)
    expect(ft.calls[0]?.virtualKeyId).toBe(a.osKeyId)
  })

  it('没有资格记录：eligibility_required', async () => {
    const a = await seedTenant(w)
    await chooseRestricted(w, a.tenantId)
    await w.q(`DELETE FROM tenant_ai_eligibility WHERE tenant_id = $1`, [a.tenantId])
    await expectClosed(a, 'eligibility_required', vn)
  })

  it('INELIGIBLE：eligibility_required', async () => {
    const a = await seedTenant(w)
    await chooseRestricted(w, a.tenantId)
    await setEligibility(w, a.tenantId, 'INELIGIBLE')
    await expectClosed(a, 'eligibility_required', vn)
  })

  it('复核日就是今天（UTC）：eligibility_required', async () => {
    const a = await seedTenant(w)
    await setEligibility(w, a.tenantId, 'ELIGIBLE', `(now() AT TIME ZONE 'UTC')::date`)
    await setChoice(w, a.tenantId, 'rv')
    await expectClosed(a, 'eligibility_required', vn)
  })
})

describe('GW-A6 保护性上限（按 UTC 日、按 model_call.cost_micros 汇总）', () => {
  it('当日用量达到本租户上限：第二次 budget_exceeded', async () => {
    const a = await seedTenant(w)
    await setCap(w, a.tenantId, '*', OPEN_RAW)
    const ft = fakeTransport()
    const gw = sessionGateway(w, a.session, ft)
    await gw.invoke(request())
    await expectAppError(gw.invoke(request()), 'budget_exceeded')
    expect(ft.calls).toHaveLength(1)
  })

  it('本租户上限为 0 即关闸', async () => {
    const a = await seedTenant(w)
    await setCap(w, a.tenantId, '*', 0)
    await expectClosed(a, 'budget_exceeded')
  })

  it('本租户的单独上限整行取代默认行：已用 10 美元时，只有默认的被拒、有 50 美元单独上限的照常', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await seedSpend(w, a.tenantId, 'other.task', DEFAULT_TENANT_CAP)
    await seedSpend(w, b.tenantId, 'other.task', DEFAULT_TENANT_CAP)
    await setCap(w, b.tenantId, '*', 50_000_000)
    await expectClosed(a, 'budget_exceeded')
    const { ft } = await invoke(b)
    expect(ft.calls).toHaveLength(1)
  })

  it('两天前的用量不计入当日', async () => {
    const a = await seedTenant(w)
    await seedSpend(w, a.tenantId, 'site.patch', DEFAULT_TENANT_CAP * 3, '2 days')
    const { ft } = await invoke(a)
    expect(ft.calls).toHaveLength(1)
  })

  it('任务键级上限独立生效，只按本任务键的当日用量算', async () => {
    const a = await seedTenant(w)
    await setCap(w, a.tenantId, 'site.patch', 3000)
    await seedSpend(w, a.tenantId, 'other.task', 5000)
    await seedSpend(w, a.tenantId, 'site.patch', 4000, '2 days')
    const ft = fakeTransport()
    const gw = sessionGateway(w, a.session, ft)
    await gw.invoke(request()) // 本任务当日 0
    await gw.invoke(request()) // 2100 < 3000
    await expectAppError(gw.invoke(request()), 'budget_exceeded') // 4200 ≥ 3000
    expect(ft.calls).toHaveLength(2)
  })

  it('别的任务键的上限（哪怕为 0）不影响 site.patch', async () => {
    const a = await seedTenant(w)
    await setCap(w, a.tenantId, 'inquiry.summarize', 0)
    const { ft } = await invoke(a)
    expect(ft.calls).toHaveLength(1)
  })

  it('全平台总闸（库里设为 0）第一批不在应用侧核对：不拦', async () => {
    const a = await seedTenant(w)
    const { ft } = await invoke(a)
    expect(ft.calls).toHaveLength(1)
  })
})

describe('GW-A7 租户状态与模态', () => {
  for (const status of ['SUSPENDED', 'CLOSED'] as const) {
    it(`租户 ${status}：forbidden`, async () => {
      const a = await seedTenant(w, { status })
      await expectClosed(a, 'forbidden')
    })
  }

  it('运行中改为 SUSPENDED，下一次即 forbidden', async () => {
    const a = await seedTenant(w)
    const ft = fakeTransport()
    const gw = sessionGateway(w, a.session, ft)
    await gw.invoke(request())
    await w.q(`UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1`, [a.tenantId])
    await expectAppError(gw.invoke(request()), 'forbidden')
    expect(ft.calls).toHaveLength(1)
  })

  for (const modality of ['IMAGE', 'VIDEO'] as const) {
    it(`modality = ${modality}：not_implemented`, async () => {
      const a = await seedTenant(w)
      await expectClosed(a, 'not_implemented', { modality, outputSchema: undefined })
    })
  }

  it('幂等键为空串或超过 200 个字符：invalid_input', async () => {
    const a = await seedTenant(w)
    await expectClosed(a, 'invalid_input', { idempotencyKey: '' })
    await expectClosed(a, 'invalid_input', { idempotencyKey: 'k'.repeat(201) })
  })
})

describe('GW-A8 全程只用 asTenant（成员身份），读快照用只读事务', () => {
  it('包一层 Db：asPlatform / asSystem / asPublic / asAuth 一被调用就记下来；成功与失败路径都不许出现', async () => {
    const a = await seedTenant(w)
    const tenantCalls: { tenantId: string; userId?: string | null; actor?: string; readOnly?: boolean }[] = []
    const forbidden: string[] = []
    const real = w.t.db
    const wrapped: Db = {
      roles: real.roles,
      asTenant: (ctx, fn) => {
        tenantCalls.push({ ...ctx })
        return real.asTenant(ctx, fn)
      },
      asPlatform: async () => {
        forbidden.push('asPlatform')
        throw new Error('asPlatform 不许用')
      },
      asSystem: async () => {
        forbidden.push('asSystem')
        throw new Error('asSystem 不许用')
      },
      asPublic: async () => {
        forbidden.push('asPublic')
        throw new Error('asPublic 不许用')
      },
      asAuth: async () => {
        forbidden.push('asAuth')
        throw new Error('asAuth 不许用')
      },
      close: async () => {
        forbidden.push('close')
      },
    }
    const ft = fakeTransport()
    const gw = sessionGateway(w, a.session, ft, wrapped)
    await gw.invoke(request())
    await expectAppError(gw.invoke(request({ modality: 'IMAGE', outputSchema: undefined })), 'not_implemented')
    const failing = fakeTransport(() => {
      throw new Error('boom')
    })
    await expectAppError(sessionGateway(w, a.session, failing, wrapped).invoke(request()), 'external_unavailable')
    expect(forbidden).toEqual([])
    expect(tenantCalls.length).toBeGreaterThanOrEqual(2)
    for (const c of tenantCalls) {
      expect(c.tenantId).toBe(a.tenantId)
      expect(c.userId).toBe(a.userId)
      expect(c.actor).toBe('MEMBER')
    }
    expect(
      tenantCalls.some((c) => c.readOnly === true),
      '读快照应当用只读事务',
    ).toBe(true)
    expect(
      tenantCalls.some((c) => !c.readOnly),
      '记账应当用写事务',
    ).toBe(true)
  })
})

// ---------------------------------------------------------------- B. 余额与落账

describe('GW-B9 成功一次后的落账', () => {
  it('model_call、usage_charge、wallet_ledger、balance_gate 逐项对得上', async () => {
    const a = await seedTenant(w)
    const before = await stateOf(w, a.tenantId)
    const key = `gwt-b9-${randomUUID()}`
    const { res } = await invoke(a, { idempotencyKey: key })
    const mc = await modelCalls(w, a.tenantId)
    expect(mc).toHaveLength(1)
    const m = mc[0]!
    expect(m.status).toBe('OK')
    expect(m.endpoint_id).toBe(w.ep.open.id)
    expect(m.task_key).toBe('site.patch')
    expect(m.data_level).toBe('INTERNAL')
    expect(m.prompt_version).toBe(PROMPT_VERSION)
    expect(Number(m.cost_micros)).toBe(OPEN_RAW)
    expect(Number(m.input_tokens)).toBe(USAGE.inputTokens + USAGE.cachedTokens)
    expect(Number(m.cached_input_tokens)).toBe(USAGE.cachedTokens)
    expect(Number(m.output_tokens)).toBe(USAGE.outputTokens)
    expect(m.initiator_kind).toBe('MEMBER')
    expect(m.initiator_id).toBe(a.userId)
    expect(m.idempotency_key).toBe(key)
    expect(m.error_code).toBeNull()
    expect(m.run_id).toBeNull()

    const uc = await usageCharges(w, a.tenantId)
    expect(uc).toHaveLength(1)
    const u = uc[0]!
    expect(u.charge_kind).toBe('MODEL')
    expect(u.currency).toBe('USD')
    expect(u.idempotency_key).toBe(key)
    expect(u.task_key).toBe('site.patch')
    expect(u.model_call_id).toBe(m.id)
    expect(u.user_id).toBe(a.userId)
    expect(u.price_list_id).toBe(w.priceListId)
    expect(u.price_item_id).toBe(w.priceItem.open)
    expect(Number(u.input_tokens)).toBe(USAGE.inputTokens)
    expect(Number(u.output_tokens)).toBe(USAGE.outputTokens)
    expect(Number(u.cached_tokens)).toBe(USAGE.cachedTokens)
    expect(Number(u.cost_micros)).toBe(OPEN_RAW)
    expect(Number(u.markup_bps)).toBe(MARKUP_BPS)
    expect(Number(u.price_micros)).toBe(applyMarkup(OPEN_RAW, MARKUP_BPS))
    expect(Number(u.amount_micros)).toBe(OPEN_CHARGED)
    expect(u.fx_rate_id).toBeNull()
    expect(u.fx_rate).toBeNull()
    expect(u.hold_id).toBeNull()
    expect(u.budget_scope).toBeNull()
    expect(u.is_retry).toBe(false)
    expect(u.is_blocked).toBe(false)

    const ledger = await w.q(
      `SELECT kind, amount_micros::text AS amt, usage_charge_id::text AS uc FROM wallet_ledger WHERE tenant_id = $1 AND kind = 'USAGE'`,
      [a.tenantId],
    )
    expect(ledger).toEqual([{ kind: 'USAGE', amt: String(-OPEN_CHARGED), uc: u.id }])
    const after = await stateOf(w, a.tenantId)
    expect(after.ledger).toBe(before.ledger + 1)
    expect(after.available).toBe((before.available ?? 0) - OPEN_CHARGED)
    expect(res.costMicrosUsd).toBe(Number(u.price_micros))
  })
})

describe('GW-B10 表里没有提示词、回复、指令、页面正文', () => {
  it('model_call、usage_charge、workflow_run 的全部列都搜不到标记串', async () => {
    const a = await seedTenant(w)
    await invoke(a)
    for (const tbl of ['model_call', 'usage_charge', 'workflow_run']) {
      const rows = await w.q(`SELECT t::text AS row FROM ${tbl} t WHERE tenant_id = $1`, [a.tenantId])
      for (const r of rows) {
        for (const mark of [INSTRUCTION_MARK, PAGE_MARK, REPLY_MARK]) expect(String(r.row), `${tbl} 含 ${mark}`).not.toContain(mark)
      }
    }
    expect((await modelCalls(w, a.tenantId)).length).toBe(1)
  })
})

describe('GW-B11 没有钱包或余额为 0', () => {
  it('没有钱包：insufficient_balance，不产生任何行', async () => {
    const a = await seedTenant(w, { balance: null })
    await expectClosed(a, 'insufficient_balance')
  })

  it('有钱包、余额 0：insufficient_balance，不产生任何行', async () => {
    const a = await seedTenant(w, { balance: 0 })
    await expectClosed(a, 'insufficient_balance')
  })
})

describe('GW-B12 余额大于 0 但不够这一笔', () => {
  it('抛 insufficient_balance、不交付输出；没有扣费与流水；model_call 记一行且计入当日用量', async () => {
    const a = await seedTenant(w, { balance: 1000 })
    const before = await stateOf(w, a.tenantId)
    const ft = fakeTransport()
    const gw = sessionGateway(w, a.session, ft)
    await expectAppError(gw.invoke(request()), 'insufficient_balance')
    expect(ft.calls).toHaveLength(1)
    const after = await stateOf(w, a.tenantId)
    expect(after.usageCharges).toBe(0)
    expect(after.ledger).toBe(before.ledger)
    expect(after.available).toBe(1000)
    const mc = await modelCalls(w, a.tenantId)
    expect(mc).toHaveLength(1)
    expect(mc[0]?.error_code).toBe('insufficient_balance')
    expect(mc[0]?.status).toBe('OK')
    expect(Number(mc[0]?.cost_micros)).toBe(OPEN_RAW)

    // 这笔成本计入保护性上限：上限恰为这笔原价时，补足余额后下一次被拒
    await setCap(w, a.tenantId, '*', OPEN_RAW)
    await credit(w, a.tenantId, 50_000_000)
    await expectAppError(gw.invoke(request()), 'budget_exceeded')
    expect(ft.calls).toHaveLength(1)
  })
})

describe('GW-B13 非美元钱包', () => {
  let rate: { today: string; id: string }

  beforeAll(async () => {
    // 马币：两天前 3.1、今天 4.45、明天 9.9（只能取今天这一行）
    await w.q(
      `INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES
         ((now() AT TIME ZONE 'UTC')::date - 2, 'MYR', 3.10000000, 'test'),
         ((now() AT TIME ZONE 'UTC')::date + 1, 'MYR', 9.90000000, 'test')`,
    )
    const r = await w.q(
      `INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ((now() AT TIME ZONE 'UTC')::date, 'MYR', 4.45000000, 'test') RETURNING id::text, effective_date::text`,
    )
    rate = { id: r[0]?.id as string, today: r[0]?.effective_date as string }
  })

  it('有汇率：amount = ceil(price × rate)，fx_rate_id、fx_rate 填上当日那一行，余额按钱包币种减少', async () => {
    const a = await seedTenant(w, { currency: 'MYR', balance: 100_000_000 })
    const before = await stateOf(w, a.tenantId)
    await invoke(a)
    const uc = await usageCharges(w, a.tenantId)
    expect(uc).toHaveLength(1)
    expect(uc[0]?.currency).toBe('MYR')
    expect(Number(uc[0]?.price_micros)).toBe(OPEN_CHARGED)
    expect(uc[0]?.fx_rate_id).toBe(rate.id)
    expect(Number(uc[0]?.fx_rate)).toBe(4.45)
    const amount = ceilFx(OPEN_CHARGED, '4.45000000')
    expect(amount).toBe(11682)
    expect(Number(uc[0]?.amount_micros)).toBe(amount)
    const after = await stateOf(w, a.tenantId)
    expect(after.available).toBe((before.available ?? 0) - amount)
  })

  it('钱包币种没有汇率（新币）：precondition_failed，传输 0 调用', async () => {
    const a = await seedTenant(w, { currency: 'SGD', balance: 100_000_000 })
    await expectClosed(a, 'precondition_failed')
  })
})

describe('GW-B14 结构化输出三次都不合格', () => {
  it('抛 validation_failed；model_call 一行 ERROR；三次用量照实记一笔扣费', async () => {
    const a = await seedTenant(w)
    const ft = fakeTransport(() => ({ rawText: '{"nope":1}', parsedJson: { nope: 1 }, usage: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } }))
    await expectAppError(sessionGateway(w, a.session, ft).invoke(request()), 'validation_failed')
    expect(ft.calls).toHaveLength(3)
    const mc = await modelCalls(w, a.tenantId)
    expect(mc).toHaveLength(1)
    expect(mc[0]?.status).toBe('ERROR')
    expect(mc[0]?.error_code).toBe('validation_failed')
    expect(Number(mc[0]?.cost_micros)).toBe(600)
    const uc = await usageCharges(w, a.tenantId)
    expect(uc).toHaveLength(1)
    expect(Number(uc[0]?.input_tokens)).toBe(300)
    expect(Number(uc[0]?.output_tokens)).toBe(150)
    expect(Number(uc[0]?.cost_micros)).toBe(600)
    expect(Number(uc[0]?.price_micros)).toBe(applyMarkup(600, MARKUP_BPS))
    expect(uc[0]?.model_call_id).toBe(mc[0]?.id)
  })
})

describe('GW-B15 主端点抛错切备用成功', () => {
  it('status = FALLBACK_OK，端点与价目取备用端点（缓存价为空按输入价）', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open', 'open2')
    const ft = fakeTransport((req) => {
      if (req.endpoint.key === EP_KEYS.open) throw new Error('primary down')
      return { rawText: JSON.stringify(OK_OUTPUT), parsedJson: OK_OUTPUT, usage: { ...USAGE } }
    })
    const res = await sessionGateway(w, a.session, ft).invoke(request())
    expect(res.usedFallback).toBe(true)
    expect(res.endpointKey).toBe(EP_KEYS.open2)
    const raw = rawOf(USAGE, [3_000_000, 4_000_000, null])
    expect(raw).toBe(5600)
    const mc = await modelCalls(w, a.tenantId)
    expect(mc).toHaveLength(1)
    expect(mc[0]?.status).toBe('FALLBACK_OK')
    expect(mc[0]?.endpoint_id).toBe(w.ep.open2.id)
    expect(Number(mc[0]?.cost_micros)).toBe(raw)
    const uc = await usageCharges(w, a.tenantId)
    expect(uc).toHaveLength(1)
    expect(uc[0]?.price_item_id).toBe(w.priceItem.open2)
    expect(Number(uc[0]?.price_micros)).toBe(applyMarkup(raw, MARKUP_BPS))
    expect(res.costMicrosUsd).toBe(applyMarkup(raw, MARKUP_BPS))
  })
})

describe('GW-B16 传输直接抛错且没有用量', () => {
  it('model_call 一行 ERROR、cost_micros = 0；没有扣费，余额不变', async () => {
    const a = await seedTenant(w)
    const before = await stateOf(w, a.tenantId)
    const ft = fakeTransport(() => {
      throw new Error('connection reset')
    })
    await expectAppError(sessionGateway(w, a.session, ft).invoke(request()), 'external_unavailable')
    const mc = await modelCalls(w, a.tenantId)
    expect(mc).toHaveLength(1)
    expect(mc[0]?.status).toBe('ERROR')
    expect(mc[0]?.error_code).toBe('external_unavailable')
    expect(Number(mc[0]?.cost_micros)).toBe(0)
    const after = await stateOf(w, a.tenantId)
    expect(after.usageCharges).toBe(0)
    expect(after.ledger).toBe(before.ledger)
    expect(after.available).toBe(before.available)
  })
})

describe('GW-B17 同一个模型调用键第二次 invoke', () => {
  it('抛 idempotency_conflict，传输 0 调用，各表行数与余额不变（重放三次也一样）', async () => {
    const a = await seedTenant(w)
    const key = `gwt-b17-${randomUUID()}`
    await invoke(a, { idempotencyKey: key })
    const mid = await stateOf(w, a.tenantId)
    for (let i = 0; i < 3; i++) await expectClosed(a, 'idempotency_conflict', { idempotencyKey: key })
    expect(await stateOf(w, a.tenantId)).toEqual(mid)
    expect(mid.usageCharges).toBe(1)
  })
})

// ---------------------------------------------------------------- 存储层直接调用

function record(tn: TenantFx, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    callId: randomUUID(),
    tenantId: tn.tenantId,
    taskKey: 'site.patch',
    dataLevel: 'INTERNAL',
    modality: 'TEXT',
    initiatorKind: 'MEMBER',
    initiatorCountry: null,
    endpointKey: EP_KEYS.open,
    provider: 'gwtopen',
    promptVersion: PROMPT_VERSION,
    usedFallback: false,
    attempts: 1,
    usage: { ...USAGE },
    rawCostMicrosUsd: OPEN_RAW,
    chargedMicrosUsd: OPEN_CHARGED,
    latencyMs: 5,
    status: 'SUCCEEDED',
    idempotencyKey: `gwt-rec-${randomUUID()}`,
    ...over,
  }
}

describe('GW-B18 直接调两次 recordCall（同一条记录）', () => {
  it('第一次记上并扣费；第二次抛 idempotency_conflict，只有一笔扣费、一条流水', async () => {
    const a = await seedTenant(w)
    const store = await sqlStore(w.t.db, a)
    const rec = record(a)
    const snap = await store.loadSnapshot({ taskKey: 'site.patch', taskCategory: 'SITE_EDIT_ASSISTANT', idempotencyKey: rec.idempotencyKey as string })
    const before = await stateOf(w, a.tenantId)
    const first = await store.recordCall({ record: rec, snapshot: snap })
    expect(first.charged).toBe(true)
    const mc = await modelCalls(w, a.tenantId)
    expect(mc.map((r) => r.id)).toEqual([first.modelCallId])
    await expectAppError(store.recordCall({ record: rec, snapshot: snap }), 'idempotency_conflict')
    await expectAppError(store.recordCall({ record: rec, snapshot: snap }), 'idempotency_conflict')
    const after = await stateOf(w, a.tenantId)
    expect(after.modelCalls).toBe(1)
    expect(after.usageCharges).toBe(1)
    expect(after.ledger).toBe(before.ledger + 1)
    expect(after.available).toBe((before.available ?? 0) - OPEN_CHARGED)
  })

  it('扣费为 0 的记录：charged = false，只记调用不记扣费', async () => {
    const a = await seedTenant(w)
    const store = await sqlStore(w.t.db, a)
    const rec = record(a, {
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
      rawCostMicrosUsd: 0,
      chargedMicrosUsd: 0,
      status: 'FAILED',
      errorCode: 'external_unavailable',
    })
    const snap = await store.loadSnapshot({ taskKey: 'site.patch', taskCategory: 'SITE_EDIT_ASSISTANT', idempotencyKey: rec.idempotencyKey as string })
    const r = await store.recordCall({ record: rec, snapshot: snap })
    expect(r.charged).toBe(false)
    const s = await stateOf(w, a.tenantId)
    expect(s.modelCalls).toBe(1)
    expect(s.usageCharges).toBe(0)
  })

  it('快照之后撤回了同意书（竞态）：写入被触发器拒绝映射成 consent_required，不留调用记录、不扣费', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'cn')
    await signConsent(w, a, ['INTERNAL'])
    const store = await sqlStore(w.t.db, a)
    const rec = record(a, { endpointKey: EP_KEYS.cn, provider: 'gwtcn' })
    const snap = await store.loadSnapshot({ taskKey: 'site.patch', taskCategory: 'SITE_EDIT_ASSISTANT', idempotencyKey: rec.idempotencyKey as string })
    await revokeConsent(w, a)
    const before = await stateOf(w, a.tenantId)
    await expectAppError(store.recordCall({ record: rec, snapshot: snap }), 'consent_required')
    expect(await stateOf(w, a.tenantId)).toEqual(before)
  })

  it('run_id：键形如 wf:<本租户运行编号>:propose 时指向那次运行；编号属于别的租户时为空', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    const run = async (tenantId: string) =>
      (
        await w.q(
          `INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, status, priority_class, trigger_info, budget_micros, idempotency_key)
           VALUES ($1, 'W3_SITE_AI_EDIT', '1', 'RUNNING', 'INTERACTIVE', '{}'::jsonb, 1000000, $2) RETURNING id::text`,
          [tenantId, `seed-run-${randomUUID()}`],
        )
      )[0]?.id as string
    const aRun = await run(a.tenantId)
    const bRun = await run(b.tenantId)
    const store = await sqlStore(w.t.db, a)
    const own = record(a, { idempotencyKey: `wf:${aRun}:propose` })
    const foreign = record(a, { idempotencyKey: `wf:${bRun}:propose` })
    for (const rec of [own, foreign]) {
      const snap = await store.loadSnapshot({ taskKey: 'site.patch', taskCategory: 'SITE_EDIT_ASSISTANT', idempotencyKey: rec.idempotencyKey as string })
      await store.recordCall({ record: rec, snapshot: snap })
    }
    const mc = await modelCalls(w, a.tenantId)
    const byKey = Object.fromEntries(mc.map((r) => [r.idempotency_key, r.run_id]))
    expect(byKey[`wf:${aRun}:propose`]).toBe(aRun)
    expect(byKey[`wf:${bRun}:propose`]).toBeNull()
    const uc = await usageCharges(w, a.tenantId)
    const ucByKey = Object.fromEntries(uc.map((r) => [r.idempotency_key, r.run_id]))
    expect(ucByKey[`wf:${aRun}:propose`]).toBe(aRun)
    expect(ucByKey[`wf:${bRun}:propose`] ?? null).toBeNull()
  })
})

describe('GW-S 快照内容（§3）', () => {
  it('字段取值：日期取库时钟 UTC、价目表与加价率、端点价目与评估分、钱包；不含资格的依据与证据、不含密钥密文', async () => {
    const a = await seedTenant(w)
    await chooseRestricted(w, a.tenantId)
    const store = await sqlStore(w.t.db, a)
    const snap = (await store.loadSnapshot({ taskKey: 'site.patch', taskCategory: 'SITE_EDIT_ASSISTANT', idempotencyKey: `gwt-s-${randomUUID()}` })) as Record<
      string,
      any
    >
    const today = (await w.q(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d`))[0]?.d
    expect(snap.tenantId).toBe(a.tenantId)
    expect(snap.todayUtc).toBe(today)
    expect(typeof snap.loadedAt).toBe('string')
    expect(snap.tenantStatus).toBe('ACTIVE')
    expect(snap.taskCategory).toBe('SITE_EDIT_ASSISTANT')
    expect(snap.priceList).toEqual({ id: w.priceListId, markupBps: MARKUP_BPS })
    const open = (snap.endpoints as any[]).find((e) => e.key === EP_KEYS.open)
    expect(open?.id).toBe(w.ep.open.id)
    expect(open?.restrictionClass).toBe('OPEN')
    expect(open?.price).toEqual({
      priceItemId: w.priceItem.open,
      unit: 'TOKEN',
      inputCostPerMtokMicros: 1_000_000,
      outputCostPerMtokMicros: 2_000_000,
      cachedCostPerMtokMicros: 500_000,
      unitCostMicros: null,
    })
    expect(open?.evaluation).toEqual({ passed: true, score: 87, threshold: 80 })
    const fl = (snap.endpoints as any[]).find((e) => e.key === EP_KEYS.faillatest)
    expect(fl?.evaluation).toEqual({ passed: false, score: 60, threshold: 80 })
    const np = (snap.endpoints as any[]).find((e) => e.key === EP_KEYS.noprice)
    if (np) expect(np.price).toBeNull()
    expect(snap.choice).toEqual({ source: 'TENANT', primaryEndpointKey: EP_KEYS.rv, fallbackEndpointKey: null })
    expect(snap.promptVersion).toEqual({ promptKey: 'site.patch', version: 3 })
    expect(snap.wallet).toEqual({ currency: 'USD', availableMicros: 100_000_000, fxRateId: null })
    expect(snap.duplicateCall).toBe(false)
    expect(snap.spend).toEqual({ tenantCapMicros: DEFAULT_TENANT_CAP, tenantSpentMicros: 0, taskCapMicros: null, taskSpentMicros: 0 })
    expect(snap.eligibilities).toEqual([{ provider: 'gwtrv', status: 'ELIGIBLE', reviewDueOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }])
    const text = JSON.stringify(snap)
    expect(text).not.toContain('BASIS-PII-MARKER')
    expect(text).not.toContain('EVIDENCE-PII-MARKER')
    expect(text).not.toContain('KEYENC-MARKER')
  })

  it('没有选型时取“标准”预设（source = PRESET_STANDARD）；同键已有调用记录时 duplicateCall = true', async () => {
    const a = await seedTenant(w)
    const key = `gwt-s2-${randomUUID()}`
    await invoke(a, { idempotencyKey: key })
    const store = await sqlStore(w.t.db, a)
    const snap = (await store.loadSnapshot({ taskKey: 'site.patch', taskCategory: 'SITE_EDIT_ASSISTANT', idempotencyKey: key })) as Record<string, any>
    expect(snap.choice).toEqual({ source: 'PRESET_STANDARD', primaryEndpointKey: EP_KEYS.open, fallbackEndpointKey: null })
    expect(snap.duplicateCall).toBe(true)
    expect(snap.spend.tenantSpentMicros).toBe(OPEN_RAW)
    expect(snap.wallet.availableMicros).toBe(100_000_000 - OPEN_CHARGED)
  })
})

// ---------------------------------------------------------------- C. 租户隔离

describe('GW-C19 甲调用不动乙的任何行', () => {
  it('乙的 model_call、usage_charge、wallet_ledger、balance_gate、workflow_run 原样', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await invoke(b)
    const snapB = await fullRows(w, b.tenantId)
    expect(snapB.model_call).toHaveLength(1)
    await invoke(a)
    await invoke(a)
    expect(await fullRows(w, b.tenantId)).toEqual(snapB)
    expect((await stateOf(w, a.tenantId)).usageCharges).toBe(2)
  })
})

describe('GW-C20 乙有、甲没有的配置，甲读不到', () => {
  it('同意书：乙签了，甲仍 consent_required；乙自己可用', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    for (const tn of [a, b]) await setChoice(w, tn.tenantId, 'cn')
    await signConsent(w, b, ['INTERNAL', 'PERSONAL'])
    await expectClosed(a, 'consent_required')
    expect((await invoke(b)).ft.calls).toHaveLength(1)
  })

  it('资格：乙 ELIGIBLE，甲没有记录仍 eligibility_required', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await chooseRestricted(w, a.tenantId)
    await w.q(`DELETE FROM tenant_ai_eligibility WHERE tenant_id = $1`, [a.tenantId])
    await chooseRestricted(w, b.tenantId)
    const vn = { initiator: { kind: 'MEMBER' as const, country: 'VN' } }
    await expectClosed(a, 'eligibility_required', vn)
    expect((await invoke(b, vn)).ft.calls).toHaveLength(1)
  })

  it('单独上限：乙的 0 上限不拦甲；乙的 50 美元上限不放宽甲（甲按默认被拒）', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await setCap(w, b.tenantId, '*', 0)
    expect((await invoke(a)).ft.calls).toHaveLength(1)
    await expectClosed(b, 'budget_exceeded')

    const c = await seedTenant(w)
    const d = await seedTenant(w)
    await seedSpend(w, c.tenantId, 'other.task', DEFAULT_TENANT_CAP)
    await setCap(w, d.tenantId, '*', 50_000_000)
    await expectClosed(c, 'budget_exceeded')
  })

  it('选型：乙选了 gwt-open-b，甲没有选仍按“标准”预设走 gwt-open-a', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await setChoice(w, b.tenantId, 'open2')
    expect((await invoke(a)).res.endpointKey).toBe(EP_KEYS.open)
    expect((await invoke(b)).res.endpointKey).toBe(EP_KEYS.open2)
  })

  it('虚拟密钥：乙有两把，甲没有仍 forbidden', async () => {
    const a = await seedTenant(w, { keys: 'none' })
    const b = await seedTenant(w)
    await expectClosed(a, 'forbidden')
    const { ft } = await invoke(b)
    expect(ft.calls[0]?.virtualKeyId).toBe(b.osKeyId)
  })

  it('当日用量：乙用掉 10 美元不算进甲的用量', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await seedSpend(w, b.tenantId, 'site.patch', DEFAULT_TENANT_CAP * 2)
    expect((await invoke(a)).ft.calls).toHaveLength(1)
  })
})

describe('GW-C21 甲乙用同一个幂等键互不影响', () => {
  it('两边各成功一次、各扣一次', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    const key = `gwt-shared-${randomUUID()}`
    await invoke(a, { idempotencyKey: key })
    await invoke(b, { idempotencyKey: key })
    for (const tn of [a, b]) {
      const s = await stateOf(w, tn.tenantId)
      expect(s.modelCalls).toBe(1)
      expect(s.usageCharges).toBe(1)
    }
    await expectClosed(a, 'idempotency_conflict', { idempotencyKey: key })
  })
})

describe('GW-C22 会话用户不是该租户的在任成员', () => {
  async function expectDenied(tenant: TenantFx, userId: string): Promise<void> {
    const before = await stateOf(w, tenant.tenantId)
    const ft = fakeTransport()
    await expectRejects(sessionGateway(w, { tenantId: tenant.tenantId, userId }, ft).invoke(request()))
    expect(ft.calls).toHaveLength(0)
    expect(await stateOf(w, tenant.tenantId)).toEqual(before)
  }

  it('别的租户的所有者拿甲的租户号：被拒', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await expectDenied(a, b.userId)
  })

  it('不属于任何租户的用户、不存在的用户号：被拒', async () => {
    const a = await seedTenant(w)
    await expectDenied(a, await addUser(w, null))
    await expectDenied(a, randomUUID())
  })

  it('停用的成员：被拒', async () => {
    const a = await seedTenant(w)
    const uid = await addUser(w, a.tenantId, 'EDITOR')
    await w.q(`UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = $1 AND user_id = $2`, [a.tenantId, uid])
    await expectDenied(a, uid)
  })
})
