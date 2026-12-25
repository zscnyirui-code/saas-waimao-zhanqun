// @vitest-environment happy-dom
// What the merchant sees for A1-08 and A1-11: the two-factor page takes a recovery code when the phone is gone, and the
// sign-in page sends a mailbox without an account to sign-up instead of calling its correct code wrong.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const actions = vi.hoisted(() => ({ requestCode: vi.fn(), verifyCode: vi.fn(), signOut: vi.fn() }))
vi.mock('@/app/login/actions', () => actions)
vi.mock('../src/app/login/actions', () => actions)

import { LoginForm } from '@/app/login/login-form'
import { TwoFactorWorkbench } from '@/app/settings/two-factor/two-factor-workbench'

const EMAIL = 'newcomer@nobody.test'

function type(input: HTMLInputElement | null | undefined, value: string) {
  if (!input) throw new Error('input not found')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe.each<EnabledAdminLocale>(['en', 'zh-CN'])('sign-in and recovery screens in %s', (locale) => {
  let host: HTMLDivElement
  let root: Root

  const mount = (node: ReactNode) => act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node)))
  const submit = (form: HTMLFormElement | null | undefined) => act(async () => form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('turns the lost authenticator off with a recovery code typed in the confirmation dialog', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ enabled: false }))
    vi.stubGlobal('fetch', fetchMock)
    await mount(
      h(TwoFactorWorkbench, {
        locale,
        accountSummary: { workspaceShortRef: 'ORG-1', accountShortRef: 'ACT-1', scopeKey: `recovery-${locale}` },
        initialStatus: { status: 'enabled', boundAtIso: '2026-12-10T08:30:00.000Z', recoveryCodesRemaining: 9, accountLabel: null },
        autoFetch: false,
      }),
    )
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="open-disable-dialog"]')?.click())
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="step-up-totp"]')
    const input = dialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    // A browser cuts typed text at maxlength; "xxxx-xxxx" is nine characters
    expect(input?.maxLength === -1 || (input?.maxLength ?? 0) >= 9).toBe(true)
    expect(dialog?.textContent).toMatch(locale === 'en' ? /recovery code/i : /恢复码/)

    await act(async () => type(input, 'a7f2-9k3m'))
    await submit(dialog?.querySelector('form'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect([url, init.method]).toEqual(['/api/account/2fa', 'DELETE'])
    expect(String((JSON.parse(String(init.body)) as { code: string }).code).toLowerCase()).toBe('a7f2-9k3m')
    expect(host.querySelector('[data-two-factor-status="disabled"]')).not.toBeNull()
  })

  it('points a mailbox without an account to sign-up, in plain words', async () => {
    actions.requestCode.mockResolvedValue({ step: 'code', email: EMAIL })
    actions.verifyCode.mockResolvedValue({ step: 'code', email: EMAIL, error: 'noAccount' })
    await mount(h(LoginForm, { available: true }))
    await act(async () => type(host.querySelector<HTMLInputElement>('input[name="email"]'), EMAIL))
    await submit(host.querySelector<HTMLInputElement>('input[name="email"]')?.form)
    await act(async () => type(host.querySelector<HTMLInputElement>('input[name="code"]'), '123456'))
    await submit(host.querySelector<HTMLInputElement>('input[name="code"]')?.form)
    expect(actions.verifyCode).toHaveBeenCalledTimes(1)

    const alert = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alert).toMatch(locale === 'en' ? /no (workspace|account)/i : /没有.*(账号|工作台|工作区)/)
    expect(alert).not.toContain('noAccount')
    expect(host.textContent).not.toContain(MESSAGES[locale].auth.invalidCode)
    expect(host.querySelector('a[href^="/signup"]')).not.toBeNull()
  })
})
