// FU-C3-PUCK-D-GW-2G 第一批验收（规格 docs/engineering/FU-C3-PUCK-D-GW-2G-SPEC.md §2、§3 第 5、6 条）端到端：
// 会话网关 createSessionModelGateway → SQL 快照存储 → 装配层。价目表里把 gwt-open-b 的价目改成按张计价（IMAGE），
// 端点本身仍声明支持 TEXT、VISION 且评估通过；文本请求不得走它（以前按 token 计价为 0，等于免费）。
// 由非实现方编写并锁定，实现者不得修改。夹具来自锁定的 fu-c3-puck-d-gw-fixtures.ts。
// 数据库只在 PGlite 上跑，未在真实 PostgreSQL 上验证。假传输不是真实模型集成。
//
// 假设（规格没写死的地方）：
// - 按次计价端点是主端点时，路由按“端点不存在”拒绝：AppError('not_found')，不改用备用端点。
// - 主端点传输失败、备用是按次计价端点时，不切备用，invoke 抛 external_unavailable；失败调用是否留 model_call 不作要求，
//   但不得有 usage_charge、不得有指向按次计价端点的 model_call。

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createWorld,
  EP_KEYS,
  expectAppError,
  fakeTransport,
  fullRows,
  modelCalls,
  OK_OUTPUT,
  OPEN_CHARGED,
  request,
  seedTenant,
  sessionGateway,
  setChoice,
  stateOf,
  type TenantFx,
  USAGE,
  usageCharges,
  type World,
} from './fu-c3-puck-d-gw-fixtures.ts'

const IMG_UNIT_COST = 40_000

let w: World

beforeAll(async () => {
  // 先建草稿价目表，改完 gwt-open-b 的价目单位再发布（发布后价目不许改）
  w = await createWorld({ priceList: 'draft' })
  await w.q(
    `UPDATE price_item
        SET unit = 'IMAGE',
            input_cost_per_mtok_micros = NULL, output_cost_per_mtok_micros = NULL, cached_cost_per_mtok_micros = NULL,
            input_price_per_mtok_micros = NULL, output_price_per_mtok_micros = NULL, cached_price_per_mtok_micros = NULL,
            unit_cost_micros = $2::bigint, unit_price_micros = ($2::bigint * (10000 + markup_bps) + 9999) / 10000
      WHERE id = $1`,
    [w.priceItem.open2, IMG_UNIT_COST],
  )
  await w.q(`UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1`, [w.priceListId, w.staffId])
}, 120_000)

afterAll(async () => {
  await w?.close()
})

describe('GW2G-E0 夹具自检', () => {
  it('gwt-open-b 在生效价目表里是 IMAGE 计价、端点声明支持 TEXT', async () => {
    const r = await w.q(
      `SELECT pi.unit, pi.unit_cost_micros::text AS uc, e.modalities, l.status
         FROM price_item pi JOIN price_list l ON l.id = pi.price_list_id JOIN model_endpoint e ON e.id = pi.model_endpoint_id
        WHERE pi.id = $1`,
      [w.priceItem.open2],
    )
    expect(r[0]?.unit).toBe('IMAGE')
    expect(Number(r[0]?.uc)).toBe(IMG_UNIT_COST)
    expect(r[0]?.modalities).toContain('TEXT')
    expect(r[0]?.status).toBe('PUBLISHED')
  })
})

async function expectRejectedNoTrace(tn: TenantFx, code: string, over = {}): Promise<void> {
  const before = await fullRows(w, tn.tenantId)
  const ft = fakeTransport()
  await expectAppError(sessionGateway(w, tn.session, ft).invoke(request(over)), code)
  expect(ft.calls, '传输层应当 0 调用').toHaveLength(0)
  expect(await fullRows(w, tn.tenantId)).toEqual(before)
}

describe('GW2G-E1 按次计价端点不接文本请求（§3 第 5 条）', () => {
  it('它是商户选的唯一端点：TEXT 请求 not_found，传输 0 调用，五张表没有任何变化', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open2')
    await expectRejectedNoTrace(a, 'not_found')
  })

  it('VISION 请求、非结构化请求同样被拒', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open2')
    await expectRejectedNoTrace(a, 'not_found', { modality: 'VISION' })
    await expectRejectedNoTrace(a, 'not_found', { outputSchema: undefined })
  })

  it('重放：同一请求（同一幂等键）连续 3 次，每次都 not_found，始终不调传输、不落账', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open2')
    const before = await fullRows(w, a.tenantId)
    const ft = fakeTransport()
    const gw = sessionGateway(w, a.session, ft)
    const req = request()
    for (let i = 0; i < 3; i += 1) await expectAppError(gw.invoke(req), 'not_found')
    expect(ft.calls).toHaveLength(0)
    expect(await fullRows(w, a.tenantId)).toEqual(before)
  })

  it('它是主端点、TOKEN 端点是备用：照样 not_found，不调传输', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open2', 'open')
    await expectRejectedNoTrace(a, 'not_found')
  })

  it('TOKEN 主端点 + 它作备用：只走 gwt-open-a，按 token 正常扣 2625', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open', 'open2')
    const before = await stateOf(w, a.tenantId)
    const ft = fakeTransport()
    const res = await sessionGateway(w, a.session, ft).invoke(request())
    expect(res.output).toEqual(OK_OUTPUT)
    expect(ft.calls.map((c) => c.endpoint.key)).toEqual([EP_KEYS.open])
    const calls = await modelCalls(w, a.tenantId)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.endpoint_id).toBe(w.ep.open.id)
    const uc = await usageCharges(w, a.tenantId)
    expect(uc).toHaveLength(1)
    expect(Number(uc[0]?.amount_micros)).toBe(OPEN_CHARGED)
    expect(uc[0]?.price_item_id).toBe(w.priceItem.open)
    const after = await stateOf(w, a.tenantId)
    expect(after.available).toBe((before.available ?? 0) - OPEN_CHARGED)
  })

  it('TOKEN 主端点传输失败、备用是它：不切过去，external_unavailable；传输只打到 gwt-open-a，没有扣费，没有指向它的调用记录', async () => {
    const a = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open', 'open2')
    const before = await stateOf(w, a.tenantId)
    const ft = fakeTransport((req) => {
      if (req.endpoint.key === EP_KEYS.open) throw new Error('upstream down')
      return { rawText: JSON.stringify(OK_OUTPUT), parsedJson: OK_OUTPUT, usage: { ...USAGE } }
    })
    await expectAppError(sessionGateway(w, a.session, ft).invoke(request()), 'external_unavailable')
    expect(ft.calls.length).toBeGreaterThanOrEqual(1)
    expect(ft.calls.every((c) => c.endpoint.key === EP_KEYS.open)).toBe(true)
    expect(await usageCharges(w, a.tenantId)).toHaveLength(0)
    for (const c of await modelCalls(w, a.tenantId)) expect(c.endpoint_id).not.toBe(w.ep.open2.id)
    const after = await stateOf(w, a.tenantId)
    expect(after.available).toBe(before.available)
    expect(after.usageCharges).toBe(0)
  })
})

describe('GW2G-E2 跨租户各自独立（§3 第 6 条）', () => {
  it('A 选它被拒、B 选 TOKEN 主 + 它备用照常扣费；交替调用，A 零痕迹、B 的扣费只在 B', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open2')
    await setChoice(w, b.tenantId, 'open', 'open2')
    const aBefore = await fullRows(w, a.tenantId)
    const bBefore = await stateOf(w, b.tenantId)
    const ftA = fakeTransport()
    const ftB = fakeTransport()
    const gwA = sessionGateway(w, a.session, ftA)
    const gwB = sessionGateway(w, b.session, ftB)

    await expectAppError(gwA.invoke(request()), 'not_found')
    await gwB.invoke(request())
    await expectAppError(gwA.invoke(request()), 'not_found')
    await gwB.invoke(request())

    expect(ftA.calls).toHaveLength(0)
    expect(await fullRows(w, a.tenantId)).toEqual(aBefore)
    expect(ftB.calls.map((c) => c.endpoint.key)).toEqual([EP_KEYS.open, EP_KEYS.open])
    expect(ftB.calls.every((c) => c.virtualKeyId === b.osKeyId)).toBe(true)
    const ucB = await usageCharges(w, b.tenantId)
    expect(ucB.map((u) => Number(u.amount_micros))).toEqual([OPEN_CHARGED, OPEN_CHARGED])
    const bAfter = await stateOf(w, b.tenantId)
    expect(bAfter.available).toBe((bBefore.available ?? 0) - 2 * OPEN_CHARGED)
  })

  it('B 的选型不影响 A：A 用 TOKEN 端点照常成功，B 选它被拒', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    await setChoice(w, a.tenantId, 'open')
    await setChoice(w, b.tenantId, 'open2')
    const ftA = fakeTransport()
    await sessionGateway(w, a.session, ftA).invoke(request())
    expect(ftA.calls.map((c) => c.endpoint.key)).toEqual([EP_KEYS.open])
    await expectRejectedNoTrace(b, 'not_found')
    expect(await usageCharges(w, a.tenantId)).toHaveLength(1)
  })
})
