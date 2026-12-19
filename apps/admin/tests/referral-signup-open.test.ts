// @vitest-environment happy-dom
// REFERRAL-SIGNUP-OPEN 验收锁测（J2-03 TDD 先行 · P1）：
// a) parseSignupHandoffParams 透传 ?ref= 与 ?referral= 参数（合法 8 位十六进制规范化为大写；非法值或 UUID 不阻断注册并标记/提示；兼容既有 handoffToken/inviteCode）。
// b) SignupWorkbench 选填推荐码输入框：合法 ?ref=/?referral= 自动预填；留空直接注册且不附带 referralCode；非法非空展示明确中英文原因并支持一键清空继续；合法非空随 POST /api/signup/complete 透传规范化 referralCode。
// c) 服务端回执处理：referralOutcome.bound=true、非阻断 bound=false + reason、以及 4xx referral_invalid 全量 reason 映射中英文案且支持一键清空继续。
// d) 事务绑定适配层 signup-referral-binding.ts：封装 bindReferralAtSignupInTx，空值跳过，失败/异常绝不抛错阻断开户事务。
// e) messages.zh-CN.json / messages.en.json 键严格对称、英文无中文混排、Tokens v2 零硬编码色值、全量控件 min-h-11、零原始 36 位 UUID 泄露。

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { bindReferralAtSignupInTxMock } = vi.hoisted(() => ({
  bindReferralAtSignupInTxMock: vi.fn(),
}))

vi.mock('@platform/db-repositories', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@platform/db-repositories')>()
  return {
    ...actual,
    bindReferralAtSignupInTx: bindReferralAtSignupInTxMock,
  }
})

const HERE = dirname(fileURLToPath(import.meta.url))
const SIGNUP_DIR = resolve(HERE, '../src/app/signup')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_REFERRER_UUID = '44444444-5555-4666-8777-888888888888'
const RAW_REFERRAL_UUID = '55555555-6666-4777-8888-999999999999'

const ALL_REFERRAL_REASONS = [
  'INVALID_CODE',
  'NOT_FOUND',
  'SELF_REFERRAL',
  'SHARED_MEMBER',
  'SAME_LEGAL_NAME',
  'REFERRER_NOT_ACTIVE',
  'CYCLE',
  'WINDOW_EXPIRED',
  'ALREADY_BOUND',
  'HAS_WALLET_ACTIVITY',
] as const

type ReferralReasonCode = (typeof ALL_REFERRAL_REASONS)[number]

interface SignupHandoffContext {
  readonly handoffToken: string | null
  readonly handoffRef: string | null
  readonly inviteCode: string | null
  readonly hadUnsafeParam: boolean
  readonly referralCode?: string | null
  readonly referralInvalid?: boolean
}

interface SignupModelModule {
  readonly parseSignupHandoffParams: (rawSearchParams: Record<string, string | string[] | undefined> | null | undefined) => SignupHandoffContext
  readonly normalizeReferralCodeInput: (raw: unknown) => string | null
  readonly mapReferralReasonCode: (raw: unknown) => ReferralReasonCode
  readonly normalizeSignupCompleteResponse: (
    httpStatus: number,
    raw: unknown,
    fallbackInput: {
      readonly workspaceName: string
      readonly workspaceSlug: string
      readonly email: string
      readonly siteDomain?: string
    },
  ) =>
    | {
        readonly kind: 'completed'
        readonly summary: {
          readonly workspaceRef: string
          readonly referralOutcome?:
            | { readonly bound: true; readonly code?: string }
            | { readonly bound: false; readonly reason: ReferralReasonCode; readonly code?: string }
        }
      }
    | { readonly kind: 'referral_invalid'; readonly reason: ReferralReasonCode }
    | { readonly kind: string }
}

interface SignupReferralBindingModule {
  readonly tryBindReferralAtSignupInTx: (
    tx: unknown,
    input: { readonly referredTenantId: string; readonly referralCode: unknown },
  ) => Promise<{
    readonly attempted: boolean
    readonly bound: boolean
    readonly skipped: boolean
    readonly code?: string
    readonly reason?: ReferralReasonCode
    readonly referralId?: string
    readonly referrerTenantId?: string
  }>
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setInputValue(input: HTMLInputElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, nextValue)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function toggleCheckbox(checkbox: HTMLInputElement) {
  checkbox.click()
}

describe('REFERRAL-SIGNUP-OPEN · 开放注册选填推荐码透传与开户事务绑定适配', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    bindReferralAtSignupInTxMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, element: React.ReactElement) {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale] }, element))
    })
  }

  async function fillAndSendEmailCode(email = 'founder@acme-solar.com') {
    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, email)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })
    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '123456')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Acme Solar Ltd.')
      setInputValue(host.querySelector('input[name="workspaceSlug"]') as HTMLInputElement, 'acme-solar')
      for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) {
        toggleCheckbox(box)
      }
    })
  }

  it('e) 中英文案键严格成对、英文零中文、Tokens v2 零硬编码色值', () => {
    const zh = JSON.parse(readFileSync(join(SIGNUP_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(SIGNUP_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenStrings(zh)
    const enFlat = flattenStrings(en)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    for (const reason of ALL_REFERRAL_REASONS) {
      expect(zhFlat[`referral.reasons.${reason}`]?.trim().length).toBeGreaterThan(0)
      expect(enFlat[`referral.reasons.${reason}`]?.trim().length).toBeGreaterThan(0)
    }
    for (const val of Object.values(enFlat)) {
      expect(val).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const codeFiles = readdirSync(SIGNUP_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    for (const file of codeFiles) {
      const cleaned = stripComments(readFileSync(join(SIGNUP_DIR, file), 'utf8'))
      expect(cleaned, `${file} must not contain hex color`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(cleaned, `${file} must not contain rgb/hsl color`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(cleaned, `${file} must not use raw Tailwind palette`).not.toMatch(
        /\b(?:bg|text|border|ring|stroke|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/,
      )
      expect(cleaned, `${file} must not use arbitrary px text size`).not.toMatch(/text-\[[0-9.]+(?:px|rem|em)\]/)
    }
  })

  it('a) parseSignupHandoffParams 透传并规范化 ?ref= 与 ?referral=，兼容既有 handoff/invite 参数', async () => {
    const model = (await import(/* @vite-ignore */ join(SIGNUP_DIR, 'signup-model.ts'))) as SignupModelModule

    expect(model.parseSignupHandoffParams({ ref: 'a1b2-c3d4' })).toMatchObject({
      referralCode: 'A1B2C3D4',
      referralInvalid: false,
      handoffToken: null,
      hadUnsafeParam: false,
    })

    expect(model.parseSignupHandoffParams({ referral: ' 0f1e2d3c ' })).toMatchObject({
      referralCode: '0F1E2D3C',
      referralInvalid: false,
    })

    expect(model.parseSignupHandoffParams({ ref: 'not-a-valid-code' })).toMatchObject({
      referralCode: null,
      referralInvalid: true,
      handoffToken: null,
    })

    const uuidRef = model.parseSignupHandoffParams({ ref: RAW_TENANT_UUID })
    expect(uuidRef.referralCode).toBeNull()
    expect(uuidRef.referralInvalid).toBe(true)
    expect(uuidRef.hadUnsafeParam).toBe(true)

    const combined = model.parseSignupHandoffParams({
      handoff: 'safe_handoff_token_1234',
      invite: 'INVITE-2026',
      ref: 'deadbeef',
    })
    expect(combined).toMatchObject({
      handoffToken: 'safe_handoff_token_1234',
      inviteCode: 'INVITE-2026',
      referralCode: 'DEADBEEF',
      referralInvalid: false,
      hadUnsafeParam: false,
    })
  })

  it('b) 选填推荐码自动预填、留空不附带 referralCode、非法值提示并支持一键清空继续', async () => {
    const { SignupWorkbench } = await import(/* @vite-ignore */ join(SIGNUP_DIR, 'signup-workbench.tsx'))
    const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = typeof url === 'string' ? url : url.toString()
      if (target.includes('/api/signup/email-code')) {
        return jsonResponse({ challengeId: 'chg_ref_1', devCode: '123456', expiresInSec: 600, cooldownSec: 60 })
      }
      return jsonResponse({
        ok: true,
        tenantId: RAW_TENANT_UUID,
        workspaceName: 'Acme Solar Ltd.',
        workspaceSlug: 'acme-solar',
        onboardingPath: '/onboarding',
        referralOutcome: { bound: true, code: 'A1B2C3D4' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(SignupWorkbench, {
        locale: 'zh-CN',
        mailTransportMode: 'local_dev',
        handoff: {
          handoffToken: null,
          handoffRef: null,
          inviteCode: null,
          hadUnsafeParam: false,
          referralCode: 'A1B2C3D4',
          referralInvalid: false,
        },
      }),
    )

    const refInput = host.querySelector<HTMLInputElement>('input[name="referralCode"]')
    expect(refInput).not.toBeNull()
    expect(refInput?.value).toBe('A1B2C3D4')
    expect(refInput?.className).toContain('min-h-11')

    await fillAndSendEmailCode()
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    const completeCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/signup/complete'))
    expect(completeCall).toBeDefined()
    const body = JSON.parse(String(completeCall?.[1]?.body)) as Record<string, unknown>
    expect(body.referralCode).toBe('A1B2C3D4')
    expect(host.querySelector('[data-referral-outcome="bound"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('b2) 留空直接注册不附带 referralCode；非法值拦截提示后一键清空可继续完成注册', async () => {
    const { SignupWorkbench } = await import(/* @vite-ignore */ join(SIGNUP_DIR, 'signup-workbench.tsx'))
    const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = typeof url === 'string' ? url : url.toString()
      if (target.includes('/api/signup/email-code')) {
        return jsonResponse({ challengeId: 'chg_ref_2', devCode: '123456', expiresInSec: 600, cooldownSec: 60 })
      }
      return jsonResponse({
        ok: true,
        tenantId: RAW_TENANT_UUID,
        workspaceName: 'Acme Solar Ltd.',
        workspaceSlug: 'acme-solar',
        onboardingPath: '/onboarding',
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('en', h(SignupWorkbench, { locale: 'en', mailTransportMode: 'local_dev' }))
    await fillAndSendEmailCode('open-owner@acme-solar.com')

    const refInput = host.querySelector<HTMLInputElement>('input[name="referralCode"]') as HTMLInputElement
    await act(async () => {
      setInputValue(refInput, 'ZZZZ-BAD!')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    expect(host.querySelector('[data-referral-notice="invalid"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    const clearBtn = host.querySelector<HTMLButtonElement>('button[data-action="clear-referral-code"]')
    expect(clearBtn).not.toBeNull()
    expect(clearBtn?.className).toContain('min-h-11')

    await act(async () => {
      clearBtn?.click()
    })
    expect(refInput.value).toBe('')
    expect(host.querySelector('[data-referral-notice="invalid"]')).toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    const completeCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/signup/complete'))
    expect(completeCall).toBeDefined()
    const body = JSON.parse(String(completeCall?.[1]?.body)) as Record<string, unknown>
    expect(Object.hasOwn(body, 'referralCode')).toBe(false)
    expect(host.querySelector('[data-signup-state="completed"]')).not.toBeNull()
  })

  it('c) 服务端回执处理：全部 10 个 reason 准确映射并展示，4xx referral_invalid 可一键清空继续', async () => {
    const model = (await import(/* @vite-ignore */ join(SIGNUP_DIR, 'signup-model.ts'))) as SignupModelModule
    const { SignupWorkbench } = await import(/* @vite-ignore */ join(SIGNUP_DIR, 'signup-workbench.tsx'))

    expect(model.mapReferralReasonCode('invalid_format')).toBe('INVALID_CODE')
    expect(model.mapReferralReasonCode('unknown_code')).toBe('NOT_FOUND')
    expect(model.mapReferralReasonCode('self_referral')).toBe('SELF_REFERRAL')
    expect(model.mapReferralReasonCode('shared_member')).toBe('SHARED_MEMBER')
    expect(model.mapReferralReasonCode('same_company')).toBe('SAME_LEGAL_NAME')
    expect(model.mapReferralReasonCode('referrer_inactive')).toBe('REFERRER_NOT_ACTIVE')
    expect(model.mapReferralReasonCode('cycle')).toBe('CYCLE')
    expect(model.mapReferralReasonCode('window_closed')).toBe('WINDOW_EXPIRED')
    expect(model.mapReferralReasonCode('already_bound')).toBe('ALREADY_BOUND')
    expect(model.mapReferralReasonCode('has_wallet_activity')).toBe('HAS_WALLET_ACTIVITY')

    for (const reason of ALL_REFERRAL_REASONS) {
      expect(model.mapReferralReasonCode(reason)).toBe(reason)
      const res = model.normalizeSignupCompleteResponse(
        200,
        {
          ok: true,
          tenantId: RAW_TENANT_UUID,
          workspaceName: 'Acme',
          workspaceSlug: 'acme-solar',
          referralOutcome: { bound: false, reason, code: 'A1B2C3D4' },
        },
        { workspaceName: 'Acme', workspaceSlug: 'acme-solar', email: 'a@b.com' },
      )
      expect(res.kind).toBe('completed')
      if (res.kind === 'completed' && 'summary' in res) {
        expect(res.summary.referralOutcome).toEqual({ bound: false, reason, code: 'A1B2C3D4' })
      }
    }

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ challengeId: 'chg_ref_3', devCode: '123456', expiresInSec: 600, cooldownSec: 60 }))
      .mockResolvedValueOnce(jsonResponse({ error: 'referral_invalid', reason: 'SELF_REFERRAL' }, 422))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          tenantId: RAW_TENANT_UUID,
          workspaceName: 'Acme Solar Ltd.',
          workspaceSlug: 'acme-solar',
          onboardingPath: '/onboarding',
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(SignupWorkbench, {
        locale: 'zh-CN',
        mailTransportMode: 'local_dev',
        handoff: {
          handoffToken: null,
          handoffRef: null,
          inviteCode: null,
          hadUnsafeParam: false,
          referralCode: 'A1B2C3D4',
          referralInvalid: false,
        },
      }),
    )
    await fillAndSendEmailCode()
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    const notice = host.querySelector<HTMLElement>('[data-referral-notice="invalid"]')
    expect(notice).not.toBeNull()
    expect(notice?.getAttribute('data-referral-reason')).toBe('SELF_REFERRAL')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="clear-referral-code"]')?.click()
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    expect(host.querySelector('[data-signup-state="completed"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('d) signup-referral-binding.ts：空值跳过、成功映射、失败与异常绝不抛错阻断开户事务', async () => {
    const adapter = (await import(/* @vite-ignore */ join(SIGNUP_DIR, 'signup-referral-binding.ts'))) as SignupReferralBindingModule
    const fakeTx = { query: vi.fn() }

    // Empty / whitespace / null -> skipped without touching DB
    for (const empty of [null, undefined, '', '   ']) {
      const skipped = await adapter.tryBindReferralAtSignupInTx(fakeTx, { referredTenantId: RAW_TENANT_UUID, referralCode: empty })
      expect(skipped).toEqual({ attempted: false, bound: false, skipped: true })
    }
    expect(bindReferralAtSignupInTxMock).not.toHaveBeenCalled()

    // Invalid format -> structured INVALID_CODE without calling DB
    const invalid = await adapter.tryBindReferralAtSignupInTx(fakeTx, { referredTenantId: RAW_TENANT_UUID, referralCode: 'NOT-HEX!' })
    expect(invalid).toEqual({ attempted: true, bound: false, skipped: false, reason: 'INVALID_CODE' })
    expect(bindReferralAtSignupInTxMock).not.toHaveBeenCalled()

    // Valid code bound successfully
    bindReferralAtSignupInTxMock.mockResolvedValueOnce({
      ok: true,
      referralId: RAW_REFERRAL_UUID,
      referrerTenantId: RAW_REFERRER_UUID,
    })
    const bound = await adapter.tryBindReferralAtSignupInTx(fakeTx, { referredTenantId: RAW_TENANT_UUID, referralCode: 'a1b2-c3d4' })
    expect(bindReferralAtSignupInTxMock).toHaveBeenCalledWith(fakeTx, { referredTenantId: RAW_TENANT_UUID, code: 'A1B2C3D4' })
    expect(bound).toEqual({
      attempted: true,
      bound: true,
      skipped: false,
      code: 'A1B2C3D4',
      referralId: RAW_REFERRAL_UUID,
      referrerTenantId: RAW_REFERRER_UUID,
    })

    // Known rejection -> structured uppercase reason
    bindReferralAtSignupInTxMock.mockResolvedValueOnce({ ok: false, reason: 'same_company' })
    const rejected = await adapter.tryBindReferralAtSignupInTx(fakeTx, { referredTenantId: RAW_TENANT_UUID, referralCode: 'A1B2C3D4' })
    expect(rejected).toEqual({ attempted: true, bound: false, skipped: false, code: 'A1B2C3D4', reason: 'SAME_LEGAL_NAME' })

    // Unexpected throw -> caught and returned as non-blocking failure (never throws)
    bindReferralAtSignupInTxMock.mockRejectedValueOnce(new Error('boom'))
    const caught = await adapter.tryBindReferralAtSignupInTx(fakeTx, { referredTenantId: RAW_TENANT_UUID, referralCode: 'A1B2C3D4' })
    expect(caught.attempted).toBe(true)
    expect(caught.bound).toBe(false)
    expect(caught.skipped).toBe(false)
    expect(caught.reason).toBe('INVALID_CODE')
  })
})
