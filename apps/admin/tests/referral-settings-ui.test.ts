// REFERRAL-ADMIN-UI 独立验收测试（J2-03 先锁后写；所有者 2026-12-18 决定，ADR-0009 / R-145 ~ R-153）：
// 1. 商户后台 /settings/referral：展示本店推荐码、分享链接（官网 /join?ref=CODE，只接受 http/https 官网地址）、当前返利比例（基数是平台加价部分）；
// 2. 推荐了谁只显示打码名称（不显示租户 ID），每家累计计提；合计：累计计提、已发放、待发放（美元，按分向下取整）；
// 3. 发放记录按钱包币种显示，并说明返利是钱包余额、可以消费但不能提现或退款（R-148）；
// 4. 没有权限（非所有者/管理员/财务）显示无权限说明，不渲染推荐码；暂无推荐码时有说明；
// 5. 中英文案成对、表格 caption + scope=col、无 'use client'。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import en from '@/app/settings/referral/messages.en.json'
import zhCN from '@/app/settings/referral/messages.zh-CN.json'
import { buildReferralShareUrl, formatBpsAsPercent, formatMicros, formatUsdMicros } from '@/app/settings/referral/referral-model'
import { ReferralSettingsView } from '@/app/settings/referral/referral-view'

const HERE = dirname(fileURLToPath(import.meta.url))
const DIR = join(HERE, '../src/app/settings/referral')

const summary = {
  code: '9F3AC21B',
  sharePath: '/join?ref=9F3AC21B',
  shareBps: 2000,
  referred: [
    { referralId: 'a0000000-0000-4000-8000-000000000001', maskedName: '慈***', boundAtIso: '2026-12-18T08:00:00.000Z', accruedUsdMicros: '1234567' },
    { referralId: 'a0000000-0000-4000-8000-000000000002', maskedName: 'L***', boundAtIso: '2026-12-17T08:00:00.000Z', accruedUsdMicros: '0' },
  ],
  totals: { accruedUsdMicros: '1234567', paidUsdMicros: '1000000', pendingUsdMicros: '234567' },
  payouts: [{ id: 'p1', currency: 'MYR', amountMicros: '4470000', amountUsdMicros: '1000000', createdAtIso: '2026-12-19T00:00:00.000Z' }],
}

describe('REFERRAL-ADMIN-UI · 模型', () => {
  it('分享链接：拼官网 /join?ref=，拒绝非 http/https 与无效地址', () => {
    expect(buildReferralShareUrl('https://www.example.com/', '/join?ref=9F3AC21B')).toBe('https://www.example.com/join?ref=9F3AC21B')
    expect(buildReferralShareUrl('https://www.example.com/some/path', '/join?ref=9F3AC21B')).toBe('https://www.example.com/join?ref=9F3AC21B')
    expect(buildReferralShareUrl('javascript:alert(1)', '/join?ref=9F3AC21B')).toBeNull()
    expect(buildReferralShareUrl('not a url', '/join?ref=9F3AC21B')).toBeNull()
    expect(buildReferralShareUrl('https://www.example.com', null)).toBeNull()
    expect(buildReferralShareUrl('https://www.example.com', '//evil.example/join')).toBeNull()
  })

  it('金额与比例显示', () => {
    expect(formatUsdMicros('1234567')).toBe('$1.23')
    expect(formatUsdMicros('-500000')).toBe('-$0.50')
    expect(formatMicros('4470000', 'MYR')).toBe('MYR 4.47')
    expect(formatMicros('1999999', 'USD')).toBe('USD 1.99')
    expect(formatBpsAsPercent(2000)).toBe('20%')
    expect(formatBpsAsPercent(1250)).toBe('12.5%')
  })
})

describe.each(['zh-CN', 'en'] as const)('REFERRAL-ADMIN-UI · 视图 %s', (locale) => {
  const copy = locale === 'en' ? en : zhCN
  const render = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(h(ReferralSettingsView, { locale, state: { kind: 'ready', summary }, wwwOrigin: 'https://www.example.com', ...extra }))

  it('展示推荐码、只读分享链接与当前比例', () => {
    const html = render()
    expect(html).toContain('9F3AC21B')
    expect(html).toMatch(/<input(?=[^>]*readonly)(?=[^>]*value="https:\/\/www\.example\.com\/join\?ref=9F3AC21B")[^>]*>/i)
    expect(html).toContain('for="referral-share-link"')
    expect(html).toContain('20%')
    expect(html).toContain(copy.rateNote)
  })

  it('推荐了谁只显示打码名称，不泄露租户或关系 ID；合计与发放记录', () => {
    const html = render()
    expect(html).toContain('慈***')
    expect(html).toContain('L***')
    expect(html).not.toContain('a0000000-0000-4000-8000-000000000001')
    expect(html).toContain('$1.23')
    expect(html).toContain('$1.00')
    expect(html).toContain('$0.23')
    expect(html).toContain('MYR 4.47')
    expect(html).toContain(copy.creditNote)
    expect(html).toMatch(/<caption[^>]*>[^<]*<\/caption>/)
    expect((html.match(/<th[^>]*scope="col"/g) ?? []).length).toBeGreaterThanOrEqual(5)
  })

  it('还没有推荐和发放时显示空状态', () => {
    const html = render({
      state: {
        kind: 'ready',
        summary: { ...summary, referred: [], payouts: [], totals: { accruedUsdMicros: '0', paidUsdMicros: '0', pendingUsdMicros: '0' } },
      },
    })
    expect(html).toContain(copy.emptyReferred)
    expect(html).toContain(copy.emptyPayouts)
  })

  it('暂无推荐码时有说明', () => {
    const html = render({ state: { kind: 'ready', summary: { ...summary, code: null, sharePath: null } } })
    expect(html).toContain(copy.noCode)
    expect(html).not.toContain('referral-share-link')
  })

  it('无权限与暂不可用', () => {
    const forbidden = render({ state: { kind: 'forbidden' } })
    expect(forbidden).toContain(copy.forbidden)
    expect(forbidden).not.toContain('9F3AC21B')
    expect(render({ state: { kind: 'unavailable' } })).toContain(copy.unavailable)
  })
})

describe('REFERRAL-ADMIN-UI · 文件与文案', () => {
  it('中英文案键成对，英文无中文', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zhCN).sort())
    expect(JSON.stringify(en)).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('页面要求登录、读本店汇总，模型与视图不声明 use client', () => {
    const page = readFileSync(join(DIR, 'page.tsx'), 'utf8')
    expect(page).toContain("export const dynamic = 'force-dynamic'")
    expect(page).toContain('requireSession')
    expect(page).toContain('getMyReferralSummaryInDb')
    for (const f of ['referral-model.ts', 'referral-view.tsx']) expect(readFileSync(join(DIR, f), 'utf8')).not.toContain("'use client'")
  })
})
