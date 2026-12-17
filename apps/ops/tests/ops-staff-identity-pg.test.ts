// @vitest-environment happy-dom
// OPS-STAFF-IDENTITY-PG（UI-OP-00 / DISPATCH-2026-12-15 §1 / P0）独立全栈真库验收测试：
// 基于全量迁移 PGlite + DB_ENTRY=ops（app_login_ops -> app_platform / app_auth）+ React DOM（390px / 1440px）验证：
//   1) 生产档位（APP_PROFILE=production）登录：未配 OPS_SESSION_SECRET 时 fail-closed 返回 unavailable；配置齐全时用员工本人加密 TOTP 因子登录成功（环境变量兜底码无效）；
//   2) 签发会话的 staffId === user_account.id（严格符合 UUID 正则），会话 role 属于权威 STAFF_ROLES（替换 OPS_*）；
//   3) 连续 5 次 TOTP 错误锁定 15 分钟，锁定期内正确动态码同样拒绝，登录表单在 zh-CN / en 与 390px / 1440px 视口下无障碍渲染“已锁定，… UTC+8 后再试”；
//   4) 登出与会话过期后安全携带经 sanitize 的 next 原路径回到 /login?next=...，并在数据库侧将服务端 OPS session 吊销为 LOGOUT；
//   5) O14（/staff）员工目录只读列表展示真实 STAFF_ROLES 角色、2FA 启用状态与马来西亚时区（UTC+8）最近登录时间，零密钥泄露；
//   6) REVIEWER 访问写操作 API（POST /api/ops/staff）返回 403，页面立即切换渲染 O14.1「没有读取权限」；通用无权限组件完整覆盖 no_read / queue_locked / access_denied 三态及「申请权限 / 返回」F12 对话框交互。

import { createHash } from 'node:crypto'
import { STAFF_ROLES, type StaffRole } from '@platform/core'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import SectionPage from '../src/app/[section]/page'
import { GET as listStaffRoute, POST as mutateStaffRoute } from '../src/app/api/ops/staff/route'
import { type OpsLoginFormState, signInOpsStaffAction, signOutOpsStaffAction } from '../src/app/login/actions'
import { OpsLoginForm } from '../src/app/login/login-form'
import { OpsAccessDeniedPanel } from '../src/components/ops-access-denied'
import { OPS_UNAUTHORIZED_VARIANTS, parseOpsUnauthorizedState } from '../src/components/ops-access-state'
import { OpsConsoleWorkbench } from '../src/components/ops-workbench'
import { proxy } from '../src/proxy'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import {
  isCanonicalStaffRole,
  mapStaffRoleToLegacyOpsRole,
  normalizeToStaffRole,
  OPS_SESSION_COOKIE,
  signOpsSession,
  verifyOpsSession,
} from '../src/server/staff-session'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEST_PROD_SIGNING_MATERIAL = 'test-ops-session-signing-key-material-2026-32b'
const ORIGIN = 'https://ops.platform.example'

const STAFF_ADMIN_UUID = 'e5000000-0000-4000-8000-000000000001'
const STAFF_REVIEWER_UUID = 'e5000000-0000-4000-8000-000000000002'
const STAFF_SUPPORT_UUID = 'e5000000-0000-4000-8000-000000000003'
const STAFF_LOCKOUT_UUID = 'e5000000-0000-4000-8000-000000000004'

const mutableEnv = process.env as Record<string, string | undefined>

const { getOpsDbMock, hasConfiguredOpsDatabaseMock, cookieJar, headerMap, redirectMock, activeLocaleRef } = vi.hoisted(() => {
  const values = new Map<string, string>()
  const hdrs = new Map<string, string>()
  return {
    getOpsDbMock: vi.fn(),
    hasConfiguredOpsDatabaseMock: vi.fn(() => true),
    cookieJar: {
      values,
      store: {
        get(name: string) {
          const value = values.get(name)
          return value === undefined ? undefined : { name, value }
        },
        set(name: string, value: string) {
          if (value === '') values.delete(name)
          else values.set(name, value)
        },
      },
      clear() {
        values.clear()
      },
    },
    headerMap: hdrs,
    redirectMock: vi.fn((target: string) => {
      throw new Error(`NEXT_REDIRECT:${target}`)
    }),
    activeLocaleRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
  }
})

vi.mock('@/server/db', () => ({
  getOpsDb: getOpsDbMock,
  hasConfiguredOpsDatabase: hasConfiguredOpsDatabaseMock,
}))

vi.mock('next/headers', () => ({
  cookies: async () => cookieJar.store,
  headers: async () => new Headers(Object.fromEntries(headerMap.entries())),
}))

vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocaleRef.value,
  getTranslations: async () => () => (activeLocaleRef.value === 'en' ? 'Skip to content' : '跳到正文'),
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => null,
}))

function setViewportWidth(width: number): void {
  const view = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM?.setViewport({ width, height: 844 })
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function postStaffJson(body: unknown): Request {
  return new Request(`${ORIGIN}/api/ops/staff`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: ORIGIN,
    },
    body: JSON.stringify(body),
  })
}

describe('OPS-STAFF-IDENTITY-PG（UI-OP-00）· 运营台真实员工 UUID 身份、STAFF_ROLES、本人 TOTP 生产登录、O14 目录与三态无权验收', () => {
  let fx: TestDb
  let opsDb: Db
  let adminBase32 = ''
  let reviewerBase32 = ''
  let lockoutBase32 = ''

  let savedEnv: Record<string, string | undefined> = {}
  let host: HTMLDivElement | null = null
  let root: Root | null = null

  beforeAll(async () => {
    savedEnv = {
      APP_PROFILE: mutableEnv.APP_PROFILE,
      NODE_ENV: mutableEnv.NODE_ENV,
      OPS_SESSION_SECRET: mutableEnv.OPS_SESSION_SECRET,
      OPS_TOTP_ENCRYPTION_KEY: mutableEnv.OPS_TOTP_ENCRYPTION_KEY,
    }
    mutableEnv.APP_PROFILE = 'production'
    mutableEnv.NODE_ENV = 'production'
    mutableEnv.OPS_SESSION_SECRET = TEST_PROD_SIGNING_MATERIAL

    fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    opsDb = createEntryDb(fx.appDriver, 'ops')
    getOpsDbMock.mockResolvedValue(opsDb)
    hasConfiguredOpsDatabaseMock.mockReturnValue(true)

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, 'prod.admin@platform.example', '周总控（平台管理员）', now()),
           ($2::uuid, 'prod.reviewer@platform.example', '林复核（独立复核员）', now()),
           ($3::uuid, 'prod.support@platform.example', '郑支持（客服专员）', now()),
           ($4::uuid, 'prod.lockout@platform.example', '王测试（锁定测试员）', now())`,
        [STAFF_ADMIN_UUID, STAFF_REVIEWER_UUID, STAFF_SUPPORT_UUID, STAFF_LOCKOUT_UUID],
      )
      await tx.query(
        `INSERT INTO staff_account (user_id, role)
         VALUES
           ($1::uuid, 'PLATFORM_ADMIN'),
           ($2::uuid, 'REVIEWER'),
           ($3::uuid, 'SUPPORT'),
           ($4::uuid, 'OPERATIONS')`,
        [STAFF_ADMIN_UUID, STAFF_REVIEWER_UUID, STAFF_SUPPORT_UUID, STAFF_LOCKOUT_UUID],
      )
    })

    const adminBundle = generateOpsStaffTotpProvisioningBundle('prod.admin@platform.example')
    const reviewerBundle = generateOpsStaffTotpProvisioningBundle('prod.reviewer@platform.example')
    const lockoutBundle = generateOpsStaffTotpProvisioningBundle('prod.lockout@platform.example')
    adminBase32 = adminBundle.base32Key
    reviewerBase32 = reviewerBundle.base32Key
    lockoutBase32 = lockoutBundle.base32Key

    await enrollOpsStaffTotpFactorInDb(opsDb, { staffId: STAFF_ADMIN_UUID, base32Key: adminBase32 })
    await enrollOpsStaffTotpFactorInDb(opsDb, { staffId: STAFF_REVIEWER_UUID, base32Key: reviewerBase32 })
    await enrollOpsStaffTotpFactorInDb(opsDb, { staffId: STAFF_LOCKOUT_UUID, base32Key: lockoutBase32 })
  }, 180_000)

  beforeEach(() => {
    cookieJar.clear()
    headerMap.clear()
    redirectMock.mockClear()
    activeLocaleRef.value = 'zh-CN'
    mutableEnv.APP_PROFILE = 'production'
    mutableEnv.NODE_ENV = 'production'
    mutableEnv.OPS_SESSION_SECRET = TEST_PROD_SIGNING_MATERIAL
    getOpsDbMock.mockResolvedValue(opsDb)
    hasConfiguredOpsDatabaseMock.mockReturnValue(true)

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    host?.remove()
    host = null
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    await fx?.close()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete mutableEnv[k]
      else mutableEnv[k] = v
    }
  })

  it('1. STAFF_ROLES 角色规范化与生产档位登录：未配密钥返回 unavailable；配置齐全时本人加密 TOTP 签发 UUID staffId 与 STAFF_ROLES 会话', async () => {
    for (const role of STAFF_ROLES) {
      expect(isCanonicalStaffRole(role)).toBe(true)
      expect(normalizeToStaffRole(role)).toBe(role)
      expect(normalizeToStaffRole(mapStaffRoleToLegacyOpsRole(role))).toBeTruthy()
    }

    // 1) 生产档位缺少 OPS_SESSION_SECRET -> 严格返回 unavailable，绝不签发 Cookie
    delete mutableEnv.OPS_SESSION_SECRET
    const missingSecretFd = new FormData()
    missingSecretFd.set('email', 'prod.admin@platform.example')
    missingSecretFd.set('totp', computeOpsStaffTotpCodeAt(adminBase32))
    missingSecretFd.set('next', '/staff')
    const unavailableRes = await signInOpsStaffAction({}, missingSecretFd)
    expect(unavailableRes).toEqual({ errorCode: 'unavailable' })
    expect(cookieJar.values.get(OPS_SESSION_COOKIE)).toBeUndefined()

    // 2) 恢复生产密钥后，提交本机固定码 246810 -> 必须被本人 TOTP 因子拒绝（totp_mismatch）
    mutableEnv.OPS_SESSION_SECRET = TEST_PROD_SIGNING_MATERIAL
    const envCodeAttemptFd = new FormData()
    envCodeAttemptFd.set('email', 'prod.admin@platform.example')
    envCodeAttemptFd.set('totp', '246810')
    envCodeAttemptFd.set('next', '/staff')
    const envCodeRes = await signInOpsStaffAction({}, envCodeAttemptFd)
    expect(envCodeRes.errorCode).toBe('totp_mismatch')
    expect(cookieJar.values.get(OPS_SESSION_COOKIE)).toBeUndefined()

    // 3) 提交员工本人验证器实时动态码 -> 生产档位登录成功并跳转 /staff
    const validFd = new FormData()
    validFd.set('email', 'prod.admin@platform.example')
    validFd.set('totp', computeOpsStaffTotpCodeAt(adminBase32))
    validFd.set('next', '/staff')
    await expect(signInOpsStaffAction({}, validFd)).rejects.toThrow('NEXT_REDIRECT:/staff')

    const signedCookie = cookieJar.values.get(OPS_SESSION_COOKIE)
    expect(signedCookie).toBeTruthy()
    const verified = await verifyOpsSession(signedCookie, TEST_PROD_SIGNING_MATERIAL)
    expect(verified).not.toBeNull()
    expect(verified?.staffId).toBe(STAFF_ADMIN_UUID)
    expect(verified?.staffId).toMatch(UUID_REGEX)
    expect(STAFF_ROLES).toContain(verified?.role as StaffRole)
    expect(verified?.role).toBe('PLATFORM_ADMIN')
    expect(verified?.staffRole).toBe('PLATFORM_ADMIN')
    expect(verified?.sessionId).toMatch(UUID_REGEX)
    expect(verified?.mfaVerified).toBe(true)
  })

  it('2. 连续 5 次 TOTP 错误锁定 15 分钟，且 390px / 1440px 双视口中英文登录表单渲染“已锁定，… UTC+8 后再试”并聚焦告警框', async () => {
    let lastState: OpsLoginFormState = {}
    for (let i = 1; i <= 5; i += 1) {
      const wrongFd = new FormData()
      wrongFd.set('email', 'prod.lockout@platform.example')
      wrongFd.set('totp', '111111')
      wrongFd.set('next', '/tenants')
      lastState = await signInOpsStaffAction(lastState, wrongFd)
      if (i < 5) {
        expect(lastState.errorCode).toBe('totp_mismatch')
      } else {
        expect(lastState.errorCode).toBe('locked')
        expect(lastState.lockedUntil).toBeTruthy()
      }
    }

    // 第 6 次即便使用员工本人正确的 TOTP 验证码，在 15 分钟锁定期内仍返回 locked
    const blockedValidFd = new FormData()
    blockedValidFd.set('email', 'prod.lockout@platform.example')
    blockedValidFd.set('totp', computeOpsStaffTotpCodeAt(lockoutBase32))
    blockedValidFd.set('next', '/tenants')
    const sixthState = await signInOpsStaffAction(lastState, blockedValidFd)
    expect(sixthState.errorCode).toBe('locked')
    expect(sixthState.lockedUntil).toBeTruthy()

    // 390px 窄屏与 1440px 桌面屏渲染 OpsLoginForm，提交触发锁定态并检查无障碍属性与双语文案
    for (const width of [390, 1440] as const) {
      setViewportWidth(width)
      await act(async () => {
        root?.render(h(StrictMode, null, h(OpsLoginForm, { locale: 'zh-CN', nextPath: '/staff', localDevTotpHint: null })))
      })
      const emailInput = host?.querySelector<HTMLInputElement>('input[name="email"]')
      const totpInput = host?.querySelector<HTMLInputElement>('input[name="totp"]')
      const submitBtn = host?.querySelector<HTMLButtonElement>('button[type="submit"]')
      expect(emailInput?.className).toContain('min-h-11')
      expect(totpInput?.className).toContain('min-h-11')
      expect(submitBtn?.className).toContain('min-h-11')

      await act(async () => {
        if (emailInput) setInputValue(emailInput, 'prod.lockout@platform.example')
        if (totpInput) setInputValue(totpInput, '111111')
      })
      await act(async () => {
        submitBtn?.click()
      })

      const alertZh = host?.querySelector<HTMLElement>('[role="alert"][data-ops-login-error="locked"]')
      expect(alertZh, `${width}px zh-CN 应展示锁定告警`).not.toBeNull()
      expect(alertZh?.textContent).toContain('已锁定')
      expect(alertZh?.textContent).toContain('后再试')
      expect(alertZh?.textContent).toContain('UTC+8')
      expect(document.activeElement).toBe(alertZh)

      // 英文渲染无任何中文字符残留
      await act(async () => {
        root?.render(h(StrictMode, null, h(OpsLoginForm, { locale: 'en', nextPath: '/staff', localDevTotpHint: null })))
      })
      const emailEn = host?.querySelector<HTMLInputElement>('input[name="email"]')
      const totpEn = host?.querySelector<HTMLInputElement>('input[name="totp"]')
      const submitEn = host?.querySelector<HTMLButtonElement>('button[type="submit"]')
      await act(async () => {
        if (emailEn) setInputValue(emailEn, 'prod.lockout@platform.example')
        if (totpEn) setInputValue(totpEn, '111111')
      })
      await act(async () => {
        submitEn?.click()
      })
      const alertEn = host?.querySelector<HTMLElement>('[role="alert"][data-ops-login-error="locked"]')
      expect(alertEn).not.toBeNull()
      expect(alertEn?.textContent).toContain('Account locked')
      expect(alertEn?.textContent).toContain('Try again after')
      expect(alertEn?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('3. 登出与会话过期回跳原路径（经 sanitize 防开放重定向），且登出同步吊销 PostgreSQL 服务端 OPS 会话', async () => {
    // 以 REVIEWER 本人 TOTP 登录
    const loginFd = new FormData()
    loginFd.set('email', 'prod.reviewer@platform.example')
    loginFd.set('totp', computeOpsStaffTotpCodeAt(reviewerBase32))
    loginFd.set('next', '/staff')
    await expect(signInOpsStaffAction({}, loginFd)).rejects.toThrow('NEXT_REDIRECT:/staff')

    const activeCookie = cookieJar.values.get(OPS_SESSION_COOKIE)
    expect(activeCookie).toBeTruthy()
    const parsedSession = await verifyOpsSession(activeCookie, TEST_PROD_SIGNING_MATERIAL)
    expect(parsedSession?.role).toBe('REVIEWER')
    expect(parsedSession?.sessionId).toMatch(UUID_REGEX)

    // 从 /staff?role=REVIEWER 发起登出 -> Cookie 清除、DB session 吊销、跳转 /login?next=%2Fstaff%3Frole%3DREVIEWER
    const signOutFd = new FormData()
    signOutFd.set('next', '/staff?role=REVIEWER')
    await expect(signOutOpsStaffAction(signOutFd)).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fstaff%3Frole%3DREVIEWER')
    expect(cookieJar.values.get(OPS_SESSION_COOKIE)).toBeUndefined()

    // 数据库中该 OPS 会话已被标记 revoked_reason = 'LOGOUT'
    const revokedCheck = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const r = await tx.query<{ revoked_reason: string | null }>(`SELECT revoked_reason FROM session WHERE id = $1::uuid`, [
        parsedSession?.sessionId,
      ])
      return r.rows[0]?.revoked_reason ?? null
    })
    expect(revokedCheck).toBe('LOGOUT')

    // 恶意外部开放重定向 next 参数在登出时被清洗回 /login
    const maliciousSignOutFd = new FormData()
    maliciousSignOutFd.set('next', 'https://attacker.example/steal')
    await expect(signOutOpsStaffAction(maliciousSignOutFd)).rejects.toThrow('NEXT_REDIRECT:/login')

    // 过期会话访问 /staff?mfa=enabled 时经 proxy 307 重定向到 /login?next=/staff?mfa=enabled
    const nowSec = Math.floor(Date.now() / 1000)
    const expiredCookie = await signOpsSession(
      {
        staffId: STAFF_REVIEWER_UUID,
        email: 'prod.reviewer@platform.example',
        role: 'REVIEWER',
        mfaVerified: true,
        iat: nowSec - 40_000,
        exp: nowSec - 10,
      },
      TEST_PROD_SIGNING_MATERIAL,
    )
    const expiredReq = new NextRequest('http://127.0.0.1:3300/staff?mfa=enabled', {
      headers: { cookie: `${OPS_SESSION_COOKIE}=${expiredCookie}` },
    })
    const proxyRes = await proxy(expiredReq)
    expect(proxyRes.status).toBe(307)
    const redirectUrl = new URL(proxyRes.headers.get('location') ?? '')
    expect(redirectUrl.pathname).toBe('/login')
    expect(redirectUrl.searchParams.get('next')).toBe('/staff?mfa=enabled')
  })

  it('4. O14（/staff）员工只读目录展示 STAFF_ROLES 角色、2FA 状态与 UTC+8 最近登录时间；REVIEWER 写操作 API 返回 403 且页面渲染 O14.1 没有读取权限', async () => {
    // 为 REVIEWER 重新签发活跃真库会话
    const sessionDigest = createHash('sha256').update('rev-sess-active-identity-pg', 'utf8').digest()
    const reviewerSession = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const r = await tx.query<{ id: string }>(
        `INSERT INTO session (user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
         VALUES ($1::uuid, 'OPS', $2, 'EMAIL_CODE', now(), now() + interval '8 hours', now() + interval '8 hours')
         RETURNING id`,
        [STAFF_REVIEWER_UUID, sessionDigest],
      )
      return r.rows[0]?.id ?? ''
    })
    const nowSec = Math.floor(Date.now() / 1000)
    const reviewerToken = await signOpsSession(
      {
        staffId: STAFF_REVIEWER_UUID,
        email: 'prod.reviewer@platform.example',
        role: 'REVIEWER',
        staffRole: 'REVIEWER',
        sessionId: reviewerSession,
        mfaVerified: true,
        iat: nowSec,
        exp: nowSec + 3600,
      },
      TEST_PROD_SIGNING_MATERIAL,
    )
    cookieJar.values.set(OPS_SESSION_COOKIE, reviewerToken)

    // 1) GET /api/ops/staff 返回真库员工目录，包含角色、2FA 状态与最近登录时间，绝不含密钥字段
    const dirRes = await listStaffRoute(new Request(`${ORIGIN}/api/ops/staff`, { method: 'GET' }))
    expect(dirRes.status).toBe(200)
    const dirJson = (await dirRes.json()) as {
      staff: Array<{
        staffId: string
        email: string | null
        displayName: string
        role: StaffRole
        mfaEnabled: boolean
        lastLoginAt: string | null
      }>
    }
    expect(dirJson.staff.length).toBeGreaterThanOrEqual(4)
    expect(JSON.stringify(dirJson)).not.toContain(adminBase32)
    expect(JSON.stringify(dirJson)).not.toContain(reviewerBase32)

    const adminRow = dirJson.staff.find((s) => s.staffId === STAFF_ADMIN_UUID)
    const supportRow = dirJson.staff.find((s) => s.staffId === STAFF_SUPPORT_UUID)
    expect(adminRow?.role).toBe('PLATFORM_ADMIN')
    expect(adminRow?.mfaEnabled).toBe(true)
    expect(adminRow?.lastLoginAt).toBeTruthy()
    expect(supportRow?.role).toBe('SUPPORT')
    expect(supportRow?.mfaEnabled).toBe(false)
    expect(supportRow?.lastLoginAt).toBeNull()

    // 2) /staff 服务端页面中英文渲染真实目录、顶栏 STAFF_ROLES 身份徽标与 UTC+8 最近登录时间
    activeLocaleRef.value = 'zh-CN'
    const staffPageZhHtml = renderToStaticMarkup(
      await SectionPage({ params: Promise.resolve({ section: 'staff' }), searchParams: Promise.resolve({}) }),
    )
    expect(staffPageZhHtml).toContain('prod.reviewer@platform.example · REVIEWER')
    expect(staffPageZhHtml).toContain('周总控（平台管理员）')
    expect(staffPageZhHtml).toContain('PLATFORM_ADMIN')
    expect(staffPageZhHtml).toContain('UTC+8')
    expect(staffPageZhHtml).toContain('尚未登录')

    activeLocaleRef.value = 'en'
    const staffPageEnHtml = renderToStaticMarkup(
      await SectionPage({ params: Promise.resolve({ section: 'staff' }), searchParams: Promise.resolve({}) }),
    )
    expect(staffPageEnHtml).toContain('PLATFORM_ADMIN')
    expect(staffPageEnHtml).toContain('Never signed in')
    expect(staffPageEnHtml).toContain('Last Sign-In (UTC+8)')

    // 3) REVIEWER 调用写操作 API POST /api/ops/staff -> 必须返回 403 forbidden
    const forbiddenWriteRes = await mutateStaffRoute(
      postStaffJson({
        targetStaffId: STAFF_SUPPORT_UUID,
        nextRole: 'OPERATIONS',
        reason: '独立复核员尝试越权提升客服员工角色',
      }),
    )
    expect(forbiddenWriteRes.status).toBe(403)
    const forbiddenBody = (await forbiddenWriteRes.json()) as { code: string }
    expect(forbiddenBody.code).toBe('forbidden')

    // 4) 客户端交互：REVIEWER 在 /staff 页面提交写操作收到 403 后，页面立即渲染 O14.1「没有读取权限」面板
    activeLocaleRef.value = 'zh-CN'
    const liveData = await loadOpsLiveSectionData('staff')
    expect(liveData.connected).toBe(true)

    const routeBackedFetcher: typeof fetch = async (_input, init) => {
      return mutateStaffRoute(
        new Request(`${ORIGIN}/api/ops/staff`, {
          method: init?.method ?? 'POST',
          headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
          body: typeof init?.body === 'string' ? init.body : undefined,
        }),
      )
    }

    const { StaffWorkbench } = await import('../src/components/workbench/platform-ops')
    const zhCopy = (await import('../src/components/messages/zh-CN.json')).default
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(StaffWorkbench, {
            wb: zhCopy.workbench,
            locale: 'zh-CN',
            liveData,
            fetcher: routeBackedFetcher,
          }),
        ),
      )
    })

    const adjustBtn = host?.querySelector<HTMLButtonElement>(`button[data-ops-action="open-role-update"][data-ops-target-staff="${STAFF_SUPPORT_UUID}"]`)
    expect(adjustBtn).not.toBeNull()
    await act(async () => adjustBtn?.click())

    const mutationDialog = host?.querySelector<HTMLDialogElement>('dialog[data-ops-drawer="staff-role-mutation"][open]')
    expect(mutationDialog).not.toBeNull()
    const reasonBox = mutationDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    await act(async () => {
      if (reasonBox) setInputValue(reasonBox, '独立复核员尝试修改客服员工角色')
    })
    await act(async () => {
      mutationDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
    })

    const noReadPanel = host?.querySelector<HTMLElement>('[data-ops-unauthorized-state="no_read"]')
    expect(noReadPanel, '403 后必须切换渲染 O14.1 没有读取权限组件').not.toBeNull()
    expect(noReadPanel?.textContent).toContain('没有读取权限')
    expect(noReadPanel?.textContent).toContain('REVIEWER')

    // 点击返回可回到只读员工目录
    const backBtn = noReadPanel?.querySelector<HTMLButtonElement>('button[data-ops-action="access-back"]')
    expect(backBtn).not.toBeNull()
    await act(async () => backBtn?.click())
    expect(host?.querySelector('[data-ops-unauthorized-state]')).toBeNull()
    expect(host?.querySelector('table')).not.toBeNull()
  })

  it('5. 通用无权限组件完整覆盖三种状态（no_read / queue_locked / access_denied）、双语 390/1440 布局与「申请权限 / 返回」F12 对话框闭环', async () => {
    expect(parseOpsUnauthorizedState('no_read')).toBe('no_read')
    expect(parseOpsUnauthorizedState('queue_locked')).toBe('queue_locked')
    expect(parseOpsUnauthorizedState('access_denied')).toBe('access_denied')
    expect(parseOpsUnauthorizedState('unknown')).toBeNull()

    const expectedZhTitles = {
      no_read: '没有读取权限',
      queue_locked: '队列访问受限',
      access_denied: '无访问权限',
    } as const

    const expectedEnTitles = {
      no_read: 'No Read Permission',
      queue_locked: 'Queue Access Restricted',
      access_denied: 'Access Denied',
    } as const

    for (const variant of OPS_UNAUTHORIZED_VARIANTS) {
      for (const width of [390, 1440] as const) {
        setViewportWidth(width)

        await act(async () => {
          root?.render(
            h(
              StrictMode,
              null,
              h(OpsAccessDeniedPanel, {
                key: `${variant}-${width}`,
                variant,
                locale: 'zh-CN',
                currentRole: 'SUPPORT',
                backHref: '/tenants',
              }),
            ),
          )
        })
        const panelZh = host?.querySelector<HTMLElement>(`[data-ops-unauthorized-state="${variant}"]`)
        expect(panelZh).not.toBeNull()
        expect(panelZh?.textContent).toContain(expectedZhTitles[variant])
        const reqBtn = panelZh?.querySelector<HTMLButtonElement>('button[data-ops-action="request-permission"]')
        const backLink = panelZh?.querySelector<HTMLAnchorElement>('a[data-ops-action="access-back"]')
        expect(reqBtn?.className).toContain('min-h-11')
        expect(backLink?.getAttribute('href')).toBe('/tenants')

        // 打开「申请权限」原生 <dialog>，空理由拦截聚焦错误框，填写理由后提交，Esc 关闭回焦触发按钮
        await act(async () => {
          reqBtn?.focus()
          reqBtn?.click()
        })
        const dialog = host?.querySelector<HTMLDialogElement>(`dialog[data-ops-drawer="access-request-${variant}"][open]`)
        expect(dialog).not.toBeNull()
        expect(dialog?.getAttribute('role')).toBeNull()
        expect(dialog?.getAttribute('aria-modal')).toBeNull()

        const textarea = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
        const submit = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
        await act(async () => submit?.click())
        expect(textarea?.getAttribute('aria-invalid')).toBe('true')
        expect(document.activeElement).toBe(textarea)

        await act(async () => {
          if (textarea) setInputValue(textarea, '协助排查关联支持工单所需的只读访问申请')
        })
        await act(async () => submit?.click())
        expect(textarea?.getAttribute('aria-invalid')).toBe('false')

        await act(async () => {
          dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
        expect(dialog?.hasAttribute('open')).toBe(false)
        expect(document.activeElement).toBe(reqBtn)

        // 英文渲染无任何中文字符且无内部画板号括号泄露
        const htmlEn = renderToStaticMarkup(
          h(OpsAccessDeniedPanel, {
            variant,
            locale: 'en',
            currentRole: 'REVIEWER',
            backHref: '/',
          }),
        )
        expect(htmlEn).toContain(expectedEnTitles[variant])
        expect(htmlEn).toContain('Request Permission')
        expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/)
        expect(htmlEn).not.toMatch(/[（(]O\d+/)
      }

      // 验证服务端路由 ?access=<variant> 直接渲染对应无权状态
      activeLocaleRef.value = 'zh-CN'
      const routeHtml = renderToStaticMarkup(
        await SectionPage({
          params: Promise.resolve({ section: 'kyb' }),
          searchParams: Promise.resolve({ access: variant }),
        }),
      )
      expect(routeHtml).toContain(`data-ops-unauthorized-state="${variant}"`)
      expect(routeHtml).toContain(expectedZhTitles[variant])
    }

    // 确认 OpsConsoleWorkbench 离线模式依然保留诚实待接入标记（防退化）
    const offlineStaffHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'staff', locale: 'zh-CN' }))
    expect(offlineStaffHtml).toContain('待接入')
  })
})
