// @vitest-environment happy-dom
// A1-11: when no new e-mail code can be sent yet, the sign-in page says how long to wait and what to do.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const actions = vi.hoisted(() => ({ requestCode: vi.fn(), verifyCode: vi.fn(), signOut: vi.fn() }))
vi.mock('@/app/login/actions', () => actions)
vi.mock('../src/app/login/actions', () => actions)

import { LoginForm } from '@/app/login/login-form'

const EMAIL = 'someone@limits.test'

describe.each<EnabledAdminLocale>(['en', 'zh-CN'])('sign-in page in %s', (locale) => {
  let host: HTMLDivElement
  let root: Root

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

  it('tells the person to wait and ask again when a new code is refused', async () => {
    actions.requestCode.mockResolvedValue({ step: 'email', email: EMAIL, error: 'limited', retryAfterSec: 14 * 60 })
    await act(async () =>
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', onError: () => {} }, h(LoginForm, { available: true }))),
    )
    const input = host.querySelector<HTMLInputElement>('input[name="email"]')
    if (!input) throw new Error('no e-mail field')
    input.value = EMAIL
    await act(async () => input.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
    expect(actions.requestCode).toHaveBeenCalledTimes(1)

    const alert = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alert).toMatch(/\b14(:00)?\b|14 ?分/)
    expect(alert).toMatch(locale === 'en' ? /\bagain\b|new code/i : /再|重新/)
    // Nothing about whether the address has an account
    expect(alert).not.toMatch(/account|workspace|账号|工作台|工作区/i)
    expect(host.querySelector<HTMLInputElement>('input[name="email"]')?.value).toBe(EMAIL)
  })
})
