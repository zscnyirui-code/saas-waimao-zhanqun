// REFERRAL-OPS-CONFIG 独立验收测试（J2-03 先锁后写；所有者 2026-12-18 决定，ADR-0009 / R-146）：
// 1. 运营台 /referrals：平台级返利比例（基数是平台加价部分）以百分比录入，最多两位小数，0–100%，转成万分比；
//    原因 4–500 字；生效时间可留空（立即生效），填了按 UTC 解释；
// 2. 只增不改：页面展示比例历史（新的在前，标出初始值），不提供编辑/删除入口；
// 3. 推荐关系列表：推荐人、被推荐商户、推荐码、绑定时间、累计计提与已发放（美元，按分向下取整显示）；
// 4. 只读角色看不到调整表单；写入结果用 role=status / role=alert 告知；
// 5. 中英文案成对、表格有 caption 与列表头 scope=col、交互控件 min-h-11；无 'use client'（纯服务端渲染 + server action）。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import en from '@/app/referrals/messages.en.json'
import zhCN from '@/app/referrals/messages.zh-CN.json'
import { canWriteReferralShareRate, formatBpsAsPercent, formatUsdMicros, parseShareRateForm, resolveReferralsStatus } from '@/app/referrals/referrals-model'
import { ReferralsOpsView } from '@/app/referrals/referrals-view'

const HERE = dirname(fileURLToPath(import.meta.url))
const DIR = join(HERE, '../src/app/referrals')

const config = [
  {
    id: 'c2',
    shareBps: 1250,
    effectiveFromIso: '2027-01-01T00:00:00.000Z',
    reason: '所有者确认下调',
    createdBy: '00000000-0000-4000-8000-000000000001',
    isSeed: false,
    createdAtIso: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'c1',
    shareBps: 2000,
    effectiveFromIso: '2026-01-01T00:00:00.000Z',
    reason: 'seed',
    createdBy: null,
    isSeed: true,
    createdAtIso: '2026-01-01T00:00:00.000Z',
  },
]
const referrals = [
  {
    referralId: 'r1',
    referrerTenantId: '11111111-1111-4111-8111-111111111111',
    referrerName: '宁波明光照明',
    referredTenantId: '22222222-2222-4222-8222-222222222222',
    referredName: '慈溪小家电',
    code: '9F3AC21B',
    boundAtIso: '2026-12-18T08:00:00.000Z',
    accruedUsdMicros: '1234567',
    paidUsdMicros: '1000000',
  },
]

function form(values: Record<string, string>) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(values)) fd.set(k, v)
  return fd
}

describe('REFERRAL-OPS-CONFIG · 模型', () => {
  it('百分比转万分比：最多两位小数、0–100', () => {
    expect(parseShareRateForm(form({ percent: '20', reason: '首轮默认' }))).toEqual({ ok: true, shareBps: 2000, effectiveFrom: null, reason: '首轮默认' })
    expect(parseShareRateForm(form({ percent: ' 12.5 ', reason: '所有者确认' }))).toMatchObject({ ok: true, shareBps: 1250 })
    expect(parseShareRateForm(form({ percent: '0', reason: '暂停返利' }))).toMatchObject({ ok: true, shareBps: 0 })
    expect(parseShareRateForm(form({ percent: '100', reason: '上限测试' }))).toMatchObject({ ok: true, shareBps: 10000 })
    for (const bad of ['', 'abc', '-1', '100.01', '12.555', '1e2', '20%']) {
      expect(parseShareRateForm(form({ percent: bad, reason: '原因足够长' })), bad).toEqual({
        ok: false,
        errors: { percent: true, reason: false, effectiveFrom: false },
      })
    }
  })

  it('原因 4–500 字，生效时间留空为立即，填了按 UTC', () => {
    expect(parseShareRateForm(form({ percent: '20', reason: '短' }))).toEqual({ ok: false, errors: { percent: false, reason: true, effectiveFrom: false } })
    expect(parseShareRateForm(form({ percent: '20', reason: 'x'.repeat(501) }))).toMatchObject({ ok: false, errors: { reason: true } })
    expect(parseShareRateForm(form({ percent: '20', reason: '下月起调整', effectiveFrom: '2027-01-01T00:00' }))).toEqual({
      ok: true,
      shareBps: 2000,
      effectiveFrom: '2027-01-01T00:00:00.000Z',
      reason: '下月起调整',
    })
    expect(parseShareRateForm(form({ percent: '20', reason: '下月起调整', effectiveFrom: 'not-a-date' }))).toEqual({
      ok: false,
      errors: { percent: false, reason: false, effectiveFrom: true },
    })
  })

  it('金额与比例显示：美元按分向下取整，比例去掉多余小数', () => {
    expect(formatUsdMicros('1234567')).toBe('$1.23')
    expect(formatUsdMicros('999')).toBe('$0.00')
    expect(formatUsdMicros('-500000')).toBe('-$0.50')
    expect(formatUsdMicros('123456789012')).toBe('$123,456.78')
    expect(formatBpsAsPercent(2000)).toBe('20%')
    expect(formatBpsAsPercent(1250)).toBe('12.5%')
    expect(formatBpsAsPercent(1)).toBe('0.01%')
  })

  it('写权限：平台管理员与财务运营可以调整，其余只读', () => {
    for (const role of ['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPS_SUPER_ADMIN']) expect(canWriteReferralShareRate(role), role).toBe(true)
    for (const role of ['OPERATIONS', 'SUPPORT', 'REVIEWER', 'OPS_READONLY', 'OPS_SUPPORT', 'OPS_RISK', ''])
      expect(canWriteReferralShareRate(role), role).toBe(false)
  })

  it('结果状态只认白名单', () => {
    expect(resolveReferralsStatus('saved')).toBe('saved')
    expect(resolveReferralsStatus(['invalid'])).toBe('invalid')
    expect(resolveReferralsStatus('forbidden')).toBe('forbidden')
    expect(resolveReferralsStatus('unavailable')).toBe('unavailable')
    expect(resolveReferralsStatus('<script>')).toBeNull()
    expect(resolveReferralsStatus(undefined)).toBeNull()
  })
})

describe.each(['zh-CN', 'en'] as const)('REFERRAL-OPS-CONFIG · 视图 %s', (locale) => {
  const copy = locale === 'en' ? en : zhCN
  const render = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(h(ReferralsOpsView, { locale, config, referrals, canWrite: true, status: null, action: '/referrals/set-rate', ...extra }))

  it('展示当前比例、历史（新的在前、标出初始值）与推荐关系', () => {
    const html = render()
    expect(html).toContain(copy.currentRateLabel)
    expect(html).toContain('12.5%')
    const history = html.slice(html.indexOf(copy.historyCaption))
    expect(history.indexOf('12.5%')).toBeLessThan(history.indexOf('20%'))
    expect(html).toContain(copy.seedBadge)
    expect(html).toContain('宁波明光照明')
    expect(html).toContain('慈溪小家电')
    expect(html).toContain('9F3AC21B')
    expect(html).toContain('$1.23')
    expect(html).toContain('$1.00')
    expect(html).toMatch(/<caption[^>]*>[^<]*<\/caption>/)
    expect((html.match(/<th[^>]*scope="col"/g) ?? []).length).toBeGreaterThanOrEqual(8)
    expect(html).not.toMatch(/编辑|删除|Edit|Delete/)
  })

  it('可写角色看到带标签的调整表单（POST、必填项、min-h-11 提交按钮）', () => {
    const html = render()
    expect(html).toMatch(/<form[^>]*method="post"/i)
    for (const id of ['referral-rate-percent', 'referral-rate-effective', 'referral-rate-reason']) {
      expect(html).toContain(`for="${id}"`)
      expect(html).toContain(`id="${id}"`)
    }
    expect(html).toMatch(/<input(?=[^>]*id="referral-rate-percent")(?=[^>]*required)[^>]*>/)
    expect(html).toMatch(/<textarea(?=[^>]*id="referral-rate-reason")(?=[^>]*required)[^>]*>/)
    expect(html).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*min-h-11)[^>]*>/)
    expect(html).toContain(copy.nonRetroactiveNote)
  })

  it('只读角色没有表单，显示只读说明', () => {
    const html = render({ canWrite: false })
    expect(html).not.toContain('<form')
    expect(html).toContain(copy.readOnlyNotice)
  })

  it('写入结果：保存成功 role=status，失败 role=alert', () => {
    expect(render({ status: 'saved' })).toMatch(new RegExp(`role="status"[^>]*>${copy.statusSaved}`))
    expect(render({ status: 'invalid' })).toMatch(new RegExp(`role="alert"[^>]*>${copy.statusInvalid}`))
    expect(render({ status: 'forbidden' })).toMatch(new RegExp(`role="alert"[^>]*>${copy.statusForbidden}`))
  })

  it('没有推荐关系时显示空状态', () => {
    expect(render({ referrals: [] })).toContain(copy.emptyReferrals)
  })
})

describe('REFERRAL-OPS-CONFIG · 文件与文案', () => {
  it('中英文案键成对，英文无中文', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zhCN).sort())
    expect(JSON.stringify(en)).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('页面有登录守卫与 server action，模型与视图不声明 use client', () => {
    const page = readFileSync(join(DIR, 'page.tsx'), 'utf8')
    expect(page).toContain("export const dynamic = 'force-dynamic'")
    expect(page).toContain('listReferralShareConfigInDb')
    expect(page).toContain('listReferralsForOpsInDb')
    expect(page).toMatch(/redirect\(|requireReferralsOpsSession/)
    const actions = readFileSync(join(DIR, 'actions.ts'), 'utf8')
    expect(actions.startsWith("'use server'")).toBe(true)
    expect(actions).toContain('setReferralShareRateInDb')
    expect(actions).toContain('canWriteReferralShareRate')
    for (const f of ['referrals-model.ts', 'referrals-view.tsx']) expect(readFileSync(join(DIR, f), 'utf8')).not.toContain("'use client'")
  })
})
