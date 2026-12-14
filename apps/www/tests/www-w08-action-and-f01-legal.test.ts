// WWW-W08-ACTION-LEGAL 独立验收测试（W08 签名短链确认页 + F01 法律文档页）。
// 覆盖：
// 1. W08 路由与组件存在性、A6-08 GET 不执行原则（页面与组件挂载不自动发请求/不伪造落库）；
// 2. W08 三态（valid 待明确确认 / executed 已执行回执 / expired 已使用或超时失效）与中英双语；
// 3. F01 法律文档 6 态（terms / privacy / dpa / ai / aup + unavailable 兜底态）与中英双语；
// 4. 统一页头页脚（WwwShell）与双语字典一致性。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ActionConfirmClient, buildActionLinkSummary, formatActionConfirmSubmissionResult, resolveActionLinkState } from '@/app/action/[token]/confirm-client'
import { resolveLegalDoc, WWW_LEGAL_DOC_SLUGS, WwwLegalPage } from '@/components/www-legal-page'
import { WwwFooter } from '@/components/www-shell'

const here = dirname(fileURLToPath(import.meta.url))
const appDir = join(here, '../src/app')

const baseShellProps = (locale: 'zh-CN' | 'en') => ({
  locale,
  adminUrl: 'http://localhost:3100',
  skipToContentLabel: locale === 'en' ? 'Skip to content' : '跳到正文',
  languageSwitcher: h('span', null, 'LANG'),
})

describe('WWW-W08-ACTION-LEGAL · 路由文件完备性', () => {
  const routes = ['action/[token]/page.tsx', 'action/[token]/confirm-client.tsx', 'legal/[[...doc]]/page.tsx']

  it.each(routes)('文件 apps/www/src/app/%s 存在', (rel) => {
    expect(existsSync(join(appDir, rel))).toBe(true)
  })
})

describe('W08 签名短链确认页 · A6-08 GET 不执行原则与令牌状态解析', () => {
  it('page.tsx 与 confirm-client.tsx 不在 GET 或组件挂载时自动执行副作用请求', () => {
    const pageSrc = readFileSync(join(appDir, 'action/[token]/page.tsx'), 'utf8')
    const clientSrc = readFileSync(join(appDir, 'action/[token]/confirm-client.tsx'), 'utf8')

    expect(pageSrc).not.toMatch(/\bfetch\s*\(/)
    expect(clientSrc).not.toMatch(/\buseEffect\s*\(/)
    expect(clientSrc).not.toMatch(/\bfetch\s*\(/)
  })

  it('resolveActionLinkState 对有效令牌默认返回 valid（绝不直接进入 executed），对畸形/过期令牌返回 expired', () => {
    expect(resolveActionLinkState('tok_9f8a7b6c5d4e')).toBe('valid')
    expect(resolveActionLinkState('')).toBe('expired')
    expect(resolveActionLinkState('short')).toBe('expired')
    expect(resolveActionLinkState('bad token with spaces!')).toBe('expired')
    expect(resolveActionLinkState('expired-12345678')).toBe('expired')
    expect(resolveActionLinkState('invalid-12345678')).toBe('expired')
    expect(resolveActionLinkState('used-12345678')).toBe('expired')
  })

  it('未接入服务端核销接口时，点击确认诚实返回 pending_integration 且 executed 为 false', () => {
    const zh = formatActionConfirmSubmissionResult('zh-CN')
    expect(zh.status).toBe('pending_integration')
    expect(zh.executed).toBe(false)
    expect(zh.message).toContain('服务端核销接口待接入')

    const en = formatActionConfirmSubmissionResult('en')
    expect(en.status).toBe('pending_integration')
    expect(en.executed).toBe(false)
    expect(en.message).toMatch(/pending integration/i)
    expect(en.message).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('buildActionLinkSummary 对令牌做脱敏指纹展示，不原样暴露完整长令牌', () => {
    const rawToken = 'act_live_0123456789abcdef9876543210'
    const summary = buildActionLinkSummary(rawToken, 'zh-CN', 'POST_CANCEL')
    expect(summary.expiresInMinutes).toBe(15)
    expect(summary.actionKind).toBe('POST_CANCEL')
    expect(summary.tokenFingerprint).not.toBe(rawToken)
    expect(summary.tokenFingerprint).toContain('…')
  })
})

describe('W08 签名短链确认页 · 三态渲染与中英双语（cnlink / cnreceipt / cnexpired）', () => {
  it('valid 态（zh-CN）：展示动作摘要、15 分钟一次性有效期、风险边界与显式 POST 确认执行按钮', () => {
    const html = renderToStaticMarkup(
      h(ActionConfirmClient, {
        locale: 'zh-CN',
        token: 'act_2026_post_cancel_9f8a7b6c',
        adminUrl: 'http://localhost:3100',
        initialState: 'valid',
        actionKind: 'POST_CANCEL',
      }),
    )

    expect(html).toContain('15 分钟')
    expect(html).toContain('仅低风险动作，高危操作需回后台二次确认')
    expect(html).toContain('确认执行')
    expect(html).toContain('method="post"')
    expect(html).toContain('type="submit"')
    expect(html).toContain('POST_CANCEL')
    expect(html).not.toMatch(/原型|模拟|prototype/i)
  })

  it('valid 态（en）：无中文残留，展示 15-minute 一次性说明、低风险边界与显式确认按钮', () => {
    const html = renderToStaticMarkup(
      h(ActionConfirmClient, {
        locale: 'en',
        token: 'act_2026_post_confirm_9f8a7b6c',
        adminUrl: 'https://admin.example.test',
        initialState: 'valid',
        actionKind: 'POST_CONFIRM',
      }),
    )

    expect(html).not.toMatch(/[\u4e00-\u9fff]/)
    expect(html).toContain('15')
    expect(html).toContain('Low-risk actions only')
    expect(html).toContain('Confirm')
    expect(html).toContain('method="post"')
    expect(html).toContain('type="submit"')
    expect(html).toContain('POST_CONFIRM')
    expect(html).not.toMatch(/prototype/i)
  })

  it('executed 态（zh-CN & en）：展示已执行回执，不再提供重复确认提交按钮', () => {
    const zh = renderToStaticMarkup(
      h(ActionConfirmClient, {
        locale: 'zh-CN',
        token: 'act_2026_receipt_9f8a7b6c',
        adminUrl: 'http://localhost:3100',
        initialState: 'executed',
      }),
    )
    expect(zh).toContain('已确认执行')
    expect(zh).toContain('一次性短链已核销')
    expect(zh).not.toContain('type="submit"')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(
      h(ActionConfirmClient, {
        locale: 'en',
        token: 'act_2026_receipt_9f8a7b6c',
        adminUrl: 'https://admin.example.test',
        initialState: 'executed',
      }),
    )
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toMatch(/Executed|Confirmed/i)
    expect(en).not.toContain('type="submit"')
    expect(en).not.toMatch(/prototype/i)
  })

  it('expired 态（zh-CN & en）：展示失效或已使用提示与返回后台入口，不再提供确认提交按钮', () => {
    const zh = renderToStaticMarkup(
      h(ActionConfirmClient, {
        locale: 'zh-CN',
        token: 'expired-9f8a7b6c',
        adminUrl: 'http://localhost:3100',
        initialState: 'expired',
      }),
    )
    expect(zh).toContain('链接已失效或已使用')
    expect(zh).toContain('15 分钟')
    expect(zh).toContain('http://localhost:3100')
    expect(zh).not.toContain('type="submit"')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(
      h(ActionConfirmClient, {
        locale: 'en',
        token: 'expired-9f8a7b6c',
        adminUrl: 'https://admin.example.test',
        initialState: 'expired',
      }),
    )
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toMatch(/expired|invalid|already used/i)
    expect(en).toContain('https://admin.example.test')
    expect(en).not.toContain('type="submit"')
    expect(en).not.toMatch(/prototype/i)
  })
})

describe('F01 法律文档页 · 6 态路由解析与中英双语渲染', () => {
  it('resolveLegalDoc 正确解析 terms / privacy / dpa / ai / aup、空路径默认 terms 及未知路径兜底态', () => {
    expect(WWW_LEGAL_DOC_SLUGS).toEqual(['terms', 'privacy', 'dpa', 'ai', 'aup'])
    expect(resolveLegalDoc(undefined)).toEqual({ status: 'ok', slug: 'terms' })
    expect(resolveLegalDoc([])).toEqual({ status: 'ok', slug: 'terms' })

    for (const slug of WWW_LEGAL_DOC_SLUGS) {
      expect(resolveLegalDoc([slug])).toEqual({ status: 'ok', slug })
    }

    expect(resolveLegalDoc(['nonexistent'])).toEqual({ status: 'unavailable', requestedSlug: 'nonexistent' })
    expect(resolveLegalDoc(['terms', 'extra'])).toEqual({ status: 'unavailable', requestedSlug: 'terms/extra' })
  })

  const docAssertions: Array<{ slug: (typeof WWW_LEGAL_DOC_SLUGS)[number]; zhKeyword: string; enKeyword: string }> = [
    { slug: 'terms', zhKeyword: '服务条款', enKeyword: 'Terms of Service' },
    { slug: 'privacy', zhKeyword: '隐私政策', enKeyword: 'Privacy Policy' },
    { slug: 'dpa', zhKeyword: '数据处理附录', enKeyword: 'Data Processing Addendum' },
    { slug: 'ai', zhKeyword: 'AI 使用与数据合规声明', enKeyword: 'AI Usage &amp; Data Compliance' },
    { slug: 'aup', zhKeyword: '可接受使用政策', enKeyword: 'Acceptable Use Policy' },
  ]

  it.each(docAssertions)('/legal/$slug 在 zh-CN 与 en 下均正确渲染当前文档、aria-current 与核心条款', ({ slug, zhKeyword, enKeyword }) => {
    const zh = renderToStaticMarkup(h(WwwLegalPage, { ...baseShellProps('zh-CN'), docSegments: [slug] }))
    expect(zh).toContain(zhKeyword)
    expect(zh).toContain(`href="/legal/${slug}" aria-current="page"`)
    expect(zh).toContain('<article')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwLegalPage, { ...baseShellProps('en'), docSegments: [slug] }))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain(enKeyword)
    expect(en).toContain(`href="/legal/${slug}" aria-current="page"`)
    expect(en).toContain('<article')
    expect(en).not.toMatch(/prototype/i)
  })

  it('第 6 态（unavailable 缺失/不可用兜底态）：中英双语提示文档暂不可用并提供全部 5 份可用法律文档入口', () => {
    const zh = renderToStaticMarkup(h(WwwLegalPage, { ...baseShellProps('zh-CN'), docSegments: ['legacy-policy'] }))
    expect(zh).toContain('请求的法律文档不存在或暂不可用')
    expect(zh).toContain('legacy-policy')
    for (const slug of WWW_LEGAL_DOC_SLUGS) {
      expect(zh).toContain(`href="/legal/${slug}"`)
    }
    expect(zh).toContain('href="/status"')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwLegalPage, { ...baseShellProps('en'), docSegments: ['legacy-policy'] }))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('legacy-policy')
    expect(en).toMatch(/unavailable|not found/i)
    for (const slug of WWW_LEGAL_DOC_SLUGS) {
      expect(en).toContain(`href="/legal/${slug}"`)
    }
    expect(en).toContain('href="/status"')
    expect(en).not.toMatch(/prototype/i)
  })

  it('WwwFooter 法律栏指向真实 /legal/terms 与 /legal/privacy 路由', () => {
    const zhFooter = renderToStaticMarkup(h(WwwFooter, { locale: 'zh-CN' }))
    expect(zhFooter).toContain('href="/legal/terms"')
    expect(zhFooter).toContain('href="/legal/privacy"')
  })
})
