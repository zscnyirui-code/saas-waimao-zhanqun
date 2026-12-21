// M-I7 模块验收测试（模块 I7 平台官网与获客，R1）：
// 覆盖 docs/spec/modules/I7-平台官网与获客.md 验收要点：
// - I7-01 页面：首页、功能、价目表、费率、行业案例（灯饰、小家电）、模板展示与详情、帮助文档与详情、注册入口、状态与法律页路由齐全；
// - I7-02 语言：中英文（zh-CN / en）全部 3 组文案 JSON 键 100% 对称、无空串，Cookie www_locale 隔离；
// - I7-03 自用：使用自身 design-tokens / i18n / /api/health / security.txt / 生产启动守卫；
// - I7-04 注册漏斗：开放注册免邀请码、选填 8 位推荐码（ADR-0009）与 utm_*/ref/plan/billing/industry/from 安全透传、防开放重定向与隐私脱敏；
// - 跨租户与会话隔离：quick-action-token 绑定 tenantId/userId/nonce，篡改或跨租户重放 fail-closed；
// - 关键动作审计回执：显式确认消费后返回完整不可伪造回执，重放返回 already_used。

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildJoinWizardHref,
  buildSignupHandoffUrl,
  parseJoinReferralParam,
  parseMarketingJoinHandoff,
  pickAttributionParams,
  resolveSafeAdminLoginUrl,
} from '../src/components/join-handoff'
import { consumeQuickActionToken, createMemoryQuickActionNonceStore, issueQuickActionToken, verifyQuickActionToken } from '../src/lib/quick-action-token'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const wwwRoot = path.resolve(__dirname, '..')
const TEST_SECRET = 'm-i7-acceptance-test-hmac-secret-32b!'

function flattenKeys(obj: Record<string, unknown>, prefix = ''): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of flattenKeys(value as Record<string, unknown>, full)) {
        out.set(k, v)
      }
    } else {
      out.set(full, value)
    }
  }
  return out
}

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(wwwRoot, relPath), 'utf8')) as Record<string, unknown>
}

describe('M-I7 · 平台官网与获客模块验收（I7-01 ~ I7-04）', () => {
  it('I7-01 页面：核心营销、案例、模板、帮助、注册、状态与法律路由文件齐全', () => {
    const requiredRoutes = [
      'src/app/page.tsx',
      'src/app/features/page.tsx',
      'src/app/pricing/page.tsx',
      'src/app/rates/page.tsx',
      'src/app/cases/page.tsx',
      'src/app/templates/page.tsx',
      'src/app/templates/[slug]/page.tsx',
      'src/app/help/page.tsx',
      'src/app/help/[slug]/page.tsx',
      'src/app/join/page.tsx',
      'src/app/status/page.tsx',
      'src/app/status/incidents/[id]/page.tsx',
      'src/app/legal/[[...doc]]/page.tsx',
      'src/app/action/[token]/page.tsx',
    ]

    for (const rel of requiredRoutes) {
      expect(existsSync(path.join(wwwRoot, rel)), `missing route: ${rel}`).toBe(true)
    }
  })

  it('I7-02 语言：中英文全部 3 组文案 JSON 键 100% 对称且无空字符串', () => {
    const pairs: readonly [string, string][] = [
      ['src/components/messages/zh-CN.json', 'src/components/messages/en.json'],
      ['src/components/detail-pages/messages.zh-CN.json', 'src/components/detail-pages/messages.en.json'],
      ['src/app/join/invite-wire/messages.zh-CN.json', 'src/app/join/invite-wire/messages.en.json'],
    ]

    for (const [zhRel, enRel] of pairs) {
      const zhMap = flattenKeys(readJson(zhRel))
      const enMap = flattenKeys(readJson(enRel))

      const missingInEn = [...zhMap.keys()].filter((k) => !enMap.has(k))
      const missingInZh = [...enMap.keys()].filter((k) => !zhMap.has(k))

      expect(missingInEn, `${zhRel} keys missing in ${enRel}`).toEqual([])
      expect(missingInZh, `${enRel} keys missing in ${zhRel}`).toEqual([])
      expect(zhMap.size).toBeGreaterThan(0)

      for (const [key, value] of zhMap) {
        if (typeof value === 'string') {
          expect(value.trim().length, `empty zh-CN value at ${zhRel}:${key}`).toBeGreaterThan(0)
        }
      }
      for (const [key, value] of enMap) {
        if (typeof value === 'string') {
          expect(value.trim().length, `empty en value at ${enRel}:${key}`).toBeGreaterThan(0)
        }
      }
    }
  })

  it('I7-03 自用：依赖自身设计令牌与国际化包，具备健康检查、security.txt 与启动守卫', () => {
    const pkg = readJson('package.json') as { dependencies?: Record<string, string> }
    expect(pkg.dependencies?.['@platform/design-tokens']).toBe('workspace:*')
    expect(pkg.dependencies?.['@platform/i18n']).toBe('workspace:*')
    expect(pkg.dependencies?.['@platform/core']).toBe('workspace:*')

    expect(existsSync(path.join(wwwRoot, 'src/app/api/health/route.ts'))).toBe(true)
    expect(existsSync(path.join(wwwRoot, 'src/app/.well-known/security.txt/route.ts'))).toBe(true)
    expect(existsSync(path.join(wwwRoot, 'src/server/boot-guard.ts'))).toBe(true)
    expect(existsSync(path.join(wwwRoot, 'src/instrumentation.ts'))).toBe(true)
  })

  it('I7-04 注册漏斗：开放注册免邀请码、白名单来源与推荐码透传、隐私脱敏与防开放重定向', () => {
    const joinHref = buildJoinWizardHref({
      plan: 'growth',
      billing: 'annual',
      industry: 'lighting',
      lang: 'zh-CN',
      from: 'pricing',
      searchParams: 'utm_source=google&utm_campaign=q4&ref=A1B2C3D4&email=secret@example.com&company=PrivateCo',
    })
    const joinUrl = new URL(joinHref, 'https://www.example.test')
    expect(joinUrl.pathname).toBe('/join')
    expect(joinUrl.searchParams.get('plan')).toBe('growth')
    expect(joinUrl.searchParams.get('billing')).toBe('annual')
    expect(joinUrl.searchParams.get('industry')).toBe('lighting')
    expect(joinUrl.searchParams.get('utm_source')).toBe('google')
    expect(joinUrl.searchParams.get('ref')).toBe('A1B2C3D4')
    expect(joinUrl.searchParams.has('email')).toBe(false)
    expect(joinUrl.searchParams.has('company')).toBe(false)

    // 推荐码解析与规范化（ADR-0009）
    expect(parseJoinReferralParam('?ref=a1b2c3d4')).toBe('A1B2C3D4')
    expect(parseJoinReferralParam('?referral=DEADBEEF&ref=A1B2C3D4')).toBe('DEADBEEF')
    expect(parseJoinReferralParam('?ref=not-valid')).toBeNull()

    // 非白名单上下文值被丢弃
    const ctx = parseMarketingJoinHandoff('?plan=hacker&billing=daily&industry=weapons&from=evil')
    expect(ctx).toEqual({})

    // 归因参数只留白名单
    const attr = pickAttributionParams('?utm_medium=cpc&password=123')
    expect(attr).toEqual({ utm_medium: 'cpc' })

    // 开放重定向与危险协议拒绝
    expect(resolveSafeAdminLoginUrl('javascript:alert(1)')).toBeNull()
    expect(resolveSafeAdminLoginUrl('//evil.example.com')).toBeNull()
    expect(resolveSafeAdminLoginUrl('https://admin.example.com/dashboard')).toBe('https://admin.example.com/login')

    // 无邀请码也可安全生成 /login 交接 URL
    const handoffUrl = buildSignupHandoffUrl('https://admin.example.com', {
      locale: 'en',
      plan: 'starter',
      billing: 'monthly',
      industry: 'appliances',
      searchParams: 'utm_source=bing&ref=1122AABB&email=hidden@example.com',
    })
    expect(handoffUrl).not.toBeNull()
    const parsedHandoff = new URL(handoffUrl ?? '')
    expect(parsedHandoff.pathname).toBe('/login')
    expect(parsedHandoff.searchParams.has('email')).toBe(false)
    expect(parsedHandoff.searchParams.get('plan')).toBe('starter')
  })

  it('跨租户隔离与关键动作审计回执：令牌绑定租户/用户，篡改拒收，显式消费生成回执且防重放', () => {
    const store = createMemoryQuickActionNonceStore()
    const nowMs = Date.parse('2026-12-21T12:00:00Z')

    const tenantAToken = issueQuickActionToken(
      {
        tenantId: 'tenant-alpha',
        userId: 'user-a1',
        actionKind: 'POST_CONFIRM',
        targetId: 'post-101',
        nowMs,
      },
      { secret: TEST_SECRET },
    )
    const tenantBToken = issueQuickActionToken(
      {
        tenantId: 'tenant-beta',
        userId: 'user-b1',
        actionKind: 'POST_CANCEL',
        targetId: 'post-202',
        nowMs,
      },
      { secret: TEST_SECRET },
    )

    // 验证阶段只读解析租户归属，不消费 nonce、不写回执
    const verifyA = verifyQuickActionToken(tenantAToken.token, { secret: TEST_SECRET, nowMs, store })
    const verifyB = verifyQuickActionToken(tenantBToken.token, { secret: TEST_SECRET, nowMs, store })
    expect(verifyA.ok && verifyA.tenantId === 'tenant-alpha' && verifyA.userId === 'user-a1').toBe(true)
    expect(verifyB.ok && verifyB.tenantId === 'tenant-beta' && verifyB.userId === 'user-b1').toBe(true)

    // 篡改 payload 中的 tenantId 必须验签失败（fail-closed）
    const [payloadPart, sigPart] = tenantAToken.token.split('.')
    const decoded = JSON.parse(Buffer.from(payloadPart ?? '', 'base64url').toString('utf8')) as Record<string, unknown>
    const forgedPayload = Buffer.from(JSON.stringify({ ...decoded, tenantId: 'tenant-beta' })).toString('base64url')
    const forgedVerify = verifyQuickActionToken(`${forgedPayload}.${sigPart}`, { secret: TEST_SECRET, nowMs, store })
    expect(forgedVerify.ok).toBe(false)
    if (!forgedVerify.ok) {
      expect(forgedVerify.reason).toBe('invalid_signature')
    }

    // 消费 A 产生审计回执，不影响租户 B 的有效令牌
    const consumeA = consumeQuickActionToken(tenantAToken.token, { secret: TEST_SECRET, nowMs, store })
    expect(consumeA.ok).toBe(true)
    if (consumeA.ok) {
      expect(consumeA.executed).toBe(true)
      expect(consumeA.receiptId.length).toBeGreaterThan(0)
      expect(consumeA.receipt.actionKind).toBe('POST_CONFIRM')
      expect(consumeA.receipt.targetId).toBe('post-101')
      expect(consumeA.receipt.consumedAtIso).toBe('2026-12-21T12:00:00.000Z')
    }

    // 重放 A 必须被拒（already_used），禁止二次执行
    const replayA = consumeQuickActionToken(tenantAToken.token, { secret: TEST_SECRET, nowMs, store })
    expect(replayA.ok).toBe(false)
    if (!replayA.ok) {
      expect(replayA.code).toBe('already_used')
      expect(replayA.executed).toBe(false)
    }

    // 租户 B 仍可独立消费并生成自己的审计回执
    const consumeB = consumeQuickActionToken(tenantBToken.token, { secret: TEST_SECRET, nowMs, store })
    expect(consumeB.ok).toBe(true)
    if (consumeB.ok && consumeA.ok) {
      expect(consumeB.receiptId).not.toBe(consumeA.receiptId)
      expect(consumeB.receipt.targetId).toBe('post-202')
    }
  })

  it('关键动作 API 守卫：POST /api/quick-actions/consume 强制同源、显式 confirm 与 JSON 格式', () => {
    const routeSrc = readFileSync(path.join(wwwRoot, 'src/app/api/quick-actions/consume/route.ts'), 'utf8')
    expect(routeSrc).toContain('isSameOriginRequest')
    expect(routeSrc).toContain('hasJsonContentType')
    expect(routeSrc).toContain('MAX_CONSUME_BODY_BYTES')
    expect(routeSrc).toContain('consumeQuickActionToken')
    expect(routeSrc).toContain('__proto__')
  })
})
