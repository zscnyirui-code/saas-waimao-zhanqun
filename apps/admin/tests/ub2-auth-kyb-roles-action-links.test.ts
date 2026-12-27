// @vitest-environment happy-dom
// UB2 Wave 2 Worker 1 acceptance & regression suite:
// - D-04: Zero Chinese (CJK) characters on English /login, /login/recover?locale=en, and server/auth.ts error messages
// - D-05: /login/recover never falsely claims "Email code verified" without a real server-verified pending-MFA session
// - D-51: /settings/kyb and /settings/verification share the exact same PostgreSQL tenant.trust_level + kyb_case + kyb_document source of truth
// - D-44: Canonical role display names (OWNER, ADMIN, EDITOR, SALES, FINANCE, VIEWER) unified across /settings/members, /settings/members-audit, /settings/security, /team/roles-invite, and /team/member-offboard in en & zh-CN
// - D-110: Remove false promise that outbound notifications send single-use signed action links; state honestly that actions are confirmed in authenticated Merchant Admin / mobile approval workbench

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const envState = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  locale: 'en' as EnabledAdminLocale,
  cookieJar: new Map<string, string>(),
  getDb: vi.fn(),
  demoSession: false,
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'accept-language': envState.locale === 'en' ? 'en-US,en;q=0.9' : 'zh-CN,zh;q=0.9' }),
  cookies: async () => ({
    get: (name: string) => (envState.cookieJar.has(name) ? { name, value: envState.cookieJar.get(name) ?? '' } : undefined),
    set: (name: string, value: string) => {
      envState.cookieJar.set(name, value)
    },
    delete: (name: string) => {
      envState.cookieJar.delete(name)
    },
  }),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => envState.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) =>
    createTranslator({ locale: envState.locale, messages: MESSAGES[envState.locale], namespace }),
}))

vi.mock('@/server/db', () => ({ getDb: envState.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => envState.session,
  requireSession: async () => {
    if (!envState.session) throw new Error('NEXT_REDIRECT:/login')
    return envState.session
  },
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: async () => envState.demoSession,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))

import { GET as getKybStatus } from '@/app/api/merchant/kyb/status/route'
import LoginPage from '@/app/login/page'
import { FactorRecoveryWorkbench } from '@/app/login/recover/factor-recovery-workbench'
import LoginRecoverPage from '@/app/login/recover/page'
import SettingsKybPage from '@/app/settings/kyb/page'
import SettingsVerificationPage from '@/app/settings/verification/page'
import { AppShell } from '@/components/app-shell'
import { completeEmailLogin, configureAdminAuthBackend, SESSION_COOKIE, startEmailLogin, totpEnv } from '@/server/auth'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const CJK_RE = /[\u4e00-\u9fff]/

function readJson<T>(relFromRepoRoot: string): T {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, relFromRepoRoot), 'utf8')) as T
}

describe('UB2 Wave 2 Worker 1 · Auth, Login, Recovery, KYB, Role Names & Action Links', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root

  const TENANT_ID = '51000000-0000-4000-8000-000000000001'
  const OWNER_ID = '51000000-0000-4000-8000-000000000011'
  const MFA_USER_ID = '51000000-0000-4000-8000-000000000012'

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'ub2-worker1-session-secret-material-0123456789')
    tdb = await createTestDb()
    const adminDb = createEntryDb(tdb.appDriver, 'admin')
    envState.getDb.mockResolvedValue(adminDb)
    configureAdminAuthBackend({ db: adminDb })

    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, trust_level)
       VALUES ($1, 'ub2-acme', 'Acme Export Hardware Co., Ltd.', '远航五金', 'MY', 'lighting', '1.0', 'ACTIVE', 'T0')`,
      [TENANT_ID],
    )
    await asPlatform(
      `INSERT INTO user_account (id, email, display_name)
       VALUES ($1, 'owner@ub2-acme.test', 'Owner Chen'),
              ($2, 'mfa-admin@ub2-acme.test', 'Admin Lee')`,
      [OWNER_ID, MFA_USER_ID],
    )
    await asPlatform(
      `INSERT INTO membership (tenant_id, user_id, role, status)
       VALUES ($1, $2, 'OWNER', 'ACTIVE'),
              ($1, $3, 'ADMIN', 'ACTIVE')`,
      [TENANT_ID, OWNER_ID, MFA_USER_ID],
    )

    const enrolled = await enrollMerchantTotpFactorInDb(adminDb, {
      userId: MFA_USER_ID,
      accountEmail: 'mfa-admin@ub2-acme.test',
      env: totpEnv(),
    })
    const code = computeMerchantTotpCodeAt(enrolled.base32Key, Date.now())
    await confirmMerchantTotpFactorInDb(adminDb, {
      userId: MFA_USER_ID,
      code,
      env: totpEnv(),
    })
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(() => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    envState.session = null
    envState.locale = 'en'
    envState.demoSession = false
    envState.cookieJar.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
  }

  async function flushUi() {
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  it('D-04: renders zero Chinese CJK characters on English /login (all states), /login/recover?locale=en, and server/auth.ts errors', async () => {
    envState.locale = 'en'
    const loginTree = await LoginPage({
      searchParams: Promise.resolve({ reason: 'expired', next: '/inquiries' }),
    })
    await mountWithIntl('en', loginTree)
    expect(host.textContent ?? '').not.toMatch(CJK_RE)

    // Switch to SMS flow on English /login and verify zero CJK
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-sms-action="open-sms"]')?.click()
    })
    expect(host.textContent ?? '').not.toMatch(CJK_RE)

    // Visiting /login/recover?locale=en even when ambient cookie/header locale is zh-CN renders 100% English
    envState.locale = 'zh-CN'
    const recoverTree = await LoginRecoverPage({
      searchParams: Promise.resolve({ locale: 'en' }),
    })
    await mountWithIntl('en', recoverTree)
    expect(host.textContent ?? '').not.toMatch(CJK_RE)

    // server/auth.ts validation error messages carry zero CJK characters
    await expect(startEmailLogin('not-an-email')).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      return !CJK_RE.test(msg)
    })
  })

  it('D-05: /login/recover does NOT falsely claim email code verified without a server-verified pending-MFA session, and DOES show it after real email OTP verification', async () => {
    envState.locale = 'en'

    // 1. Direct unauthenticated visit to /login/recover (even with ?challenge=spoofed_token) -> must NOT claim email code verified
    const directTree = await LoginRecoverPage({
      searchParams: Promise.resolve({ challenge: 'spoofed_unverified_token', mode: 'totp' }),
    })
    await mountWithIntl('en', directTree)
    expect(host.querySelector('[data-slot="pending-factor-banner"]')).toBeNull()
    expect(host.textContent ?? '').not.toContain('Email code verified')
    expect(host.querySelector('[data-slot="unverified-factor-banner"]')).not.toBeNull()

    // 2. Standalone FactorRecoveryWorkbench without explicit emailVerifiedPendingFactor also defaults to unverified (fail-closed)
    await mountWithIntl('en', h(FactorRecoveryWorkbench, { locale: 'en' }))
    expect(host.querySelector('[data-slot="pending-factor-banner"]')).toBeNull()
    expect(host.textContent ?? '').not.toContain('Email code verified')

    // 3. Real PostgreSQL email OTP verification for a 2FA-enabled user -> issues pending-MFA session cookie -> /login/recover legitimately confirms email code verified
    const started = await startEmailLogin('mfa-admin@ub2-acme.test')
    expect(started.devCode).toMatch(/^\d{6}$/)
    const completed = await completeEmailLogin(started.challengeId, started.devCode ?? '')
    expect(completed?.requiresMfa).toBe(true)
    envState.cookieJar.set(SESSION_COOKIE, completed?.token ?? '')

    const verifiedPendingTree = await LoginRecoverPage({
      searchParams: Promise.resolve({ mode: 'totp' }),
    })
    await mountWithIntl('en', verifiedPendingTree)
    expect(host.querySelector('[data-slot="pending-factor-banner"]')).not.toBeNull()
    expect(host.textContent ?? '').toContain('Email code verified')
  })

  it('D-51: /settings/kyb and /settings/verification share the exact same PostgreSQL tenant.trust_level and kyb_case dossier/review state without contradiction', async () => {
    envState.locale = 'en'
    envState.session = { tenantId: TENANT_ID, userId: OWNER_ID }
    vi.stubGlobal('fetch', async () => getKybStatus(new Request('https://admin.neutral-host.test/api/merchant/kyb/status')))

    // Seed a NEEDS_INFO kyb_case +REGISTRATION_CERT kyb_document with reviewer merchant_request
    const [caseRow] = await asPlatform<{ id: string }>(
      `INSERT INTO kyb_case (
         tenant_id, status, review_round, appeal_used, submitted_at, decided_at,
         registration_country, registration_no, legal_name, legal_representative, registered_address,
         decision_reason, merchant_request
       ) VALUES (
         $1, 'NEEDS_INFO', 2, false, now(), now(),
         'MY', '202601000888', 'Acme Export Hardware Co., Ltd.', 'Owner Chen', '88 Jalan Industri, KL',
         'Internal staff reason only',
         $2::jsonb
       ) RETURNING id::text AS id`,
      [
        TENANT_ID,
        JSON.stringify({
          items: ['BUSINESS_REGISTRATION_PROOF'],
          note: 'Please upload page 2 with clear company seal.',
        }),
      ],
    )
    await asPlatform(
      `INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256, uploaded_by)
       VALUES ($1, $2::uuid, 'REGISTRATION_CERT', 'kyb/reg-cert.enc', 'acme-reg-cert.pdf', 'application/pdf', 4096, repeat('ab', 32), $3)`,
      [TENANT_ID, caseRow?.id, OWNER_ID],
    )

    // Render /settings/kyb
    const kybPageEl = (await SettingsKybPage()) as ReactElement<Parameters<typeof AppShell>[0]>
    const kybShell = await AppShell(kybPageEl.props)
    await mountWithIntl('en', kybShell)
    await flushUi()
    const kybReady = host.querySelector<HTMLElement>('[data-kyb-state="ready"]')
    expect(kybReady?.dataset.trustTier).toBe('T0')
    expect(kybReady?.dataset.activePhase).toBe('NEEDS_INFO')
    const kybNeedsInfoText = host.textContent ?? ''
    expect(kybNeedsInfoText).toContain('Please upload page 2 with clear company seal.')
    expect(kybNeedsInfoText).toContain('Certified business registration extract')
    expect(kybNeedsInfoText).toContain('Acme Export Hardware Co., Ltd.')
    expect(kybNeedsInfoText).toContain('202601000888')
    expect(kybNeedsInfoText).toContain('acme-reg-cert.pdf')
    expect(kybNeedsInfoText).not.toContain('Internal staff reason only')

    // Render /settings/verification for the exact same tenant
    const verPageEl = (await SettingsVerificationPage()) as ReactElement<Parameters<typeof AppShell>[0]>
    const verShell = await AppShell(verPageEl.props)
    await mountWithIntl('en', verShell)
    await flushUi()
    expect(host.querySelector('[data-slot="verification-branch-panel"]')?.getAttribute('data-branch')).toBe('kybmore')
    const verNeedsInfoText = host.textContent ?? ''
    expect(verNeedsInfoText).toContain('T0')
    expect(verNeedsInfoText).toContain('Please upload page 2 with clear company seal.')
    expect(verNeedsInfoText).toContain('Certified business registration extract')
    expect(verNeedsInfoText).toContain('Acme Export Hardware Co., Ltd.')
    expect(verNeedsInfoText).toContain('202601000888')
    expect(verNeedsInfoText).toContain('acme-reg-cert.pdf')
    expect(verNeedsInfoText).not.toContain('Internal staff reason only')

    // Verify an APPROVED kyb_case with tenant.trust_level = 'T2' reports T2 on BOTH /settings/kyb and /settings/verification (never contradicting T2 with T1)
    const TENANT_T2_ID = '51000000-0000-4000-8000-000000000002'
    const OWNER_T2_ID = '51000000-0000-4000-8000-000000000021'
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, trust_level)
       VALUES ($1, 'ub2-t2-acme', 'Global T2 Precision Ltd.', '高信精密', 'SG', 'lighting', '1.0', 'ACTIVE', 'T0')`,
      [TENANT_T2_ID],
    )
    await asPlatform(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@ub2-t2.test', 'Owner Lim')`, [OWNER_T2_ID])
    await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT_T2_ID, OWNER_T2_ID])
    await asPlatform(
      `INSERT INTO kyb_case (
         tenant_id, status, review_round, appeal_used, submitted_at, decided_at, approved_at,
         registration_country, registration_no, legal_name, legal_representative, registered_address
       ) VALUES (
         $1, 'APPROVED', 1, false, now(), now(), now(),
         'SG', '202699999K', 'Global T2 Precision Ltd.', 'Owner Lim', '1 Raffles Place, Singapore'
       )`,
      [TENANT_T2_ID],
    )
    await asPlatform(`UPDATE tenant SET kyc_verified_at = now(), trust_level = 'T2' WHERE id = $1`, [TENANT_T2_ID])

    envState.session = { tenantId: TENANT_T2_ID, userId: OWNER_T2_ID }

    const kybT2El = (await SettingsKybPage()) as ReactElement<Parameters<typeof AppShell>[0]>
    await mountWithIntl('en', await AppShell(kybT2El.props))
    await flushUi()
    expect(host.querySelector<HTMLElement>('[data-kyb-state="ready"]')?.dataset.trustTier).toBe('T2')
    expect(host.querySelector('[data-tier-step="T2"]')?.getAttribute('aria-current')).toBe('step')

    const verT2El = (await SettingsVerificationPage()) as ReactElement<Parameters<typeof AppShell>[0]>
    await mountWithIntl('en', await AppShell(verT2El.props))
    await flushUi()
    expect(host.querySelector('[data-slot="verification-branch-panel"]')?.getAttribute('data-branch')).toBe('trust')
    expect(host.textContent ?? '').toContain('T2')
    expect(host.querySelector('[data-slot="current-trust-tier"]')?.getAttribute('data-trust-tier')).toBe('T2')

    // Preflight draft copy on /settings/kyb does not falsely claim formal submission is closed
    const kybMessagesEn = readJson<{ form: { receipts: { draftSavedDesc: string } } }>('apps/admin/src/app/settings/kyb/messages.en.json')
    expect(kybMessagesEn.form.receipts.draftSavedDesc).not.toMatch(/Formal submission will open once/i)
  })

  it('D-44: uses one canonical display name per role (OWNER, ADMIN, EDITOR, SALES, FINANCE, VIEWER) across all member, security, and team pages in en & zh-CN', () => {
    const membersEn = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/settings/members/messages.en.json').roles
    const membersZh = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/settings/members/messages.zh-CN.json').roles
    const auditEn = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/settings/members-audit/messages.en.json').roles
    const auditZh = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/settings/members-audit/messages.zh-CN.json').roles
    const securityEn = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/settings/security/messages.en.json').roles
    const securityZh = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/settings/security/messages.zh-CN.json').roles
    const rolesInviteEn = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/team/roles-invite/messages.en.json').roles
    const rolesInviteZh = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/team/roles-invite/messages.zh-CN.json').roles
    const offboardEn = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/team/member-offboard/messages.en.json').roles
    const offboardZh = readJson<{ roles: Record<string, string> }>('apps/admin/src/app/team/member-offboard/messages.zh-CN.json').roles

    const canonicalEn = {
      OWNER: 'Owner',
      ADMIN: 'Admin',
      EDITOR: 'Content Editor',
      SALES: 'Sales Specialist',
      FINANCE: 'Finance Specialist',
      VIEWER: 'Read-only Viewer',
    } as const

    const canonicalZh = {
      OWNER: '所有者',
      ADMIN: '管理员',
      EDITOR: '内容编辑',
      SALES: '外贸业务',
      FINANCE: '财务专员',
      VIEWER: '只读成员',
    } as const

    for (const [role, expected] of Object.entries(canonicalEn)) {
      const lower = role.toLowerCase()
      expect(membersEn[role], `settings/members en ${role}`).toBe(expected)
      expect(securityEn[role], `settings/security en ${role}`).toBe(expected)
      expect(offboardEn[lower], `team/member-offboard en ${lower}`).toBe(expected)
      if (lower in auditEn) expect(auditEn[lower], `settings/members-audit en ${lower}`).toBe(expected)
      if (lower in rolesInviteEn) expect(rolesInviteEn[lower], `team/roles-invite en ${lower}`).toBe(expected)
    }

    for (const [role, expected] of Object.entries(canonicalZh)) {
      const lower = role.toLowerCase()
      expect(membersZh[role], `settings/members zh-CN ${role}`).toBe(expected)
      expect(securityZh[role], `settings/security zh-CN ${role}`).toBe(expected)
      expect(offboardZh[lower], `team/member-offboard zh-CN ${lower}`).toBe(expected)
      if (lower in auditZh) expect(auditZh[lower], `settings/members-audit zh-CN ${lower}`).toBe(expected)
      if (lower in rolesInviteZh) expect(rolesInviteZh[lower], `team/roles-invite zh-CN ${lower}`).toBe(expected)
    }
  })

  it('D-110: removes false promise of outbound single-use signed action links and states honestly that approvals happen in authenticated Merchant Admin / mobile approval workbench', () => {
    const wwwEn = readJson<{ pages: { actionConfirm: Record<string, string> } }>('apps/www/src/components/messages/en.json').pages.actionConfirm
    const wwwZh = readJson<{ pages: { actionConfirm: Record<string, string> } }>('apps/www/src/components/messages/zh-CN.json').pages.actionConfirm

    expect(wwwEn.eyebrow).not.toMatch(/Single-Use Signed Action Link/i)
    expect(wwwZh.eyebrow).not.toContain('一次性签名短链确认')

    const combinedEn = Object.values(wwwEn).join(' ')
    expect(combinedEn).toMatch(/do not (?:send|issue|email) unauthenticated action links/i)
    expect(combinedEn).toMatch(/authenticated Merchant Admin|mobile approval workbench/i)

    const combinedZh = Object.values(wwwZh).join(' ')
    expect(combinedZh).toMatch(/不(?:发送|外发)免登录/)
    expect(combinedZh).toMatch(/商户后台|移动审批/)
  })
})
