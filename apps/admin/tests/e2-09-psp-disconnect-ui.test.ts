// @vitest-environment happy-dom
// E2-09 on /settings/payments: disconnecting the payment provider has its own confirm step with a two-factor code, says
// what it does in both languages, and never claims success the server did not give. Only `fetch` is replaced.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PspOnboardingWorkbench } from '@/app/settings/payments/psp-onboarding-workbench'

const LIST = '/api/merchant/psp/connections'
const ID = '4f9a82c1-7b3d-4e51-9a20-112233445566'
const CONNECTION = {
  id: ID,
  provider: 'AIRWALLEX',
  backendConnected: true,
  b007SandboxAvailable: false,
  environment: 'DRAFT',
  publicClientId: 'awx_client_acme_01',
  apiSecretMask: '•••• •••• •••• 7K2M',
  webhookSecretMask: '•••• •••• ••••',
  returnUrl: '',
  liveActivatedAtIso: null,
}
const CJK = /[\u3400-\u9fff]/
const json = (body: unknown, status = 200) => Response.json(body, { status })

describe('E2-09 disconnect the payment provider: page', () => {
  let host: HTMLDivElement
  let root: Root
  let connected: boolean
  let answer: () => Response | Promise<Response>
  let sent: { url: string; code: string | null; body: unknown }[]

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    connected = true
    sent = []
    answer = () => {
      connected = false
      return json({ ok: true })
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if ((init?.method ?? 'GET') === 'GET') {
          return url === LIST ? json({ connections: connected ? [CONNECTION] : [], backendConnected: true, b007SandboxAvailable: false }) : json({ accounts: [] })
        }
        sent.push({ url, code: new Headers(init?.headers).get('x-step-up-code'), body: JSON.parse(String(init?.body)) })
        return answer()
      }),
    )
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const flush = () =>
    act(async () => {
      for (let n = 0; n < 10; n += 1) await Promise.resolve()
      await new Promise((done) => setTimeout(done, 0))
    })
  const mount = async (locale: EnabledAdminLocale) => {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, h(PspOnboardingWorkbench, { locale })))
    })
    await flush()
    expect(host.querySelector('[data-psp-state="ready"]')).not.toBeNull()
  }
  const find = <E extends Element>(selector: string): E => {
    const found = host.querySelector<E>(selector)
    if (!found) throw new Error(`missing on the page: ${selector}`)
    return found
  }
  const click = async (selector: string) => {
    await act(async () => find<HTMLElement>(selector).click())
    await flush()
  }
  const type = async (value: string) => {
    const input = find<HTMLInputElement>('#psp-disconnect-dialog [data-input="disconnect-totp"]')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const OPEN = '[data-action="open-disconnect-dialog"]'
  const CONFIRM = '#psp-disconnect-dialog [data-action="confirm-disconnect"]'
  const dialog = () => find<HTMLDialogElement>('dialog#psp-disconnect-dialog')
  const mask = () => find('[data-secret-mask="api-secret"]').textContent ?? ''
  const stillConnected = () => {
    expect(host.querySelector('[data-slot="disconnected-notice"]')).toBeNull()
    expect(mask()).toContain('7K2M')
    expect(find<HTMLButtonElement>(OPEN).disabled).toBe(false)
  }

  it('offers nothing to disconnect while no provider is connected', async () => {
    connected = false
    await mount('en')
    expect(mask()).not.toContain('7K2M')
    expect(host.querySelector(OPEN)).toBeNull()
  })

  it.each([
    ['en', /disconnect/i, /unpaid/i, /keys?/i],
    ['zh-CN', /断开/, /未付/, /密钥/],
  ] as const)('%s: asks first, says that unpaid links end and keys are erased, and sends nothing without a 6-digit code', async (locale, verb, unpaid, keys) => {
    await mount(locale)
    expect(find(OPEN).textContent).toMatch(verb)
    await click(OPEN)
    expect(dialog().open).toBe(true)
    const text = dialog().textContent ?? ''
    for (const expected of [verb, unpaid, keys]) expect(text).toMatch(expected)
    if (locale === 'en') expect(text).not.toMatch(CJK)
    expect(text).not.toContain(ID)
    const input = find<HTMLInputElement>('#psp-disconnect-dialog [data-input="disconnect-totp"]')
    expect(host.querySelector(`label[for="${input.id}"]`)?.textContent?.trim()).toBeTruthy()

    for (const code of ['', '12ab']) {
      if (code) await type(code)
      await act(async () => find<HTMLButtonElement>(CONFIRM).click())
      await flush()
    }
    expect(sent).toEqual([])
    expect(dialog().open).toBe(true)
    stillConnected()
  })

  it.each(['en', 'zh-CN'] as const)('%s: after the right code it sends one request, then shows no stored keys and says it is disconnected', async (locale) => {
    let release: () => void = () => {}
    const finish = answer
    answer = () => new Promise<Response>((done) => (release = () => done(finish())))
    await mount(locale)
    await click(OPEN)
    await type('318924')
    await act(async () => {
      find<HTMLButtonElement>(CONFIRM).click()
      find<HTMLButtonElement>(CONFIRM).click()
    })
    await click(CONFIRM)
    expect(sent.map((r) => [r.url, r.code])).toEqual([[`${LIST}/${ID}/disconnect`, '318924']])
    expect(host.querySelector('[data-slot="disconnected-notice"]')).toBeNull()

    release()
    await flush()
    const notice = find('[data-slot="disconnected-notice"]')
    expect(notice.textContent).toMatch(locale === 'en' ? /disconnected/i : /已断开/)
    if (locale === 'en') expect(notice.textContent).not.toMatch(CJK)
    expect(host.querySelector<HTMLDialogElement>('dialog#psp-disconnect-dialog')?.open ?? false).toBe(false)
    expect(host.querySelector(OPEN)).toBeNull()
    expect(mask()).not.toContain('7K2M')
    expect(sent).toHaveLength(1)
  })

  it('keeps the connection on the page and says why when the code is refused, then accepts a new one', async () => {
    const finish = answer
    answer = () => json({ code: 'forbidden', reason: 'step_up_failed' }, 403)
    await mount('en')
    await click(OPEN)
    await type('000000')
    await click(CONFIRM)
    expect(sent).toHaveLength(1)
    expect(dialog().open).toBe(true)
    expect(dialog().querySelector('[role="alert"]')?.textContent).toMatch(/code/i)
    stillConnected()

    answer = finish
    await type('318924')
    await click(CONFIRM)
    expect(sent.map((r) => r.code)).toEqual(['000000', '318924'])
    expect(host.querySelector('[data-slot="disconnected-notice"]')).not.toBeNull()
  })

  it('sends a member without an authenticator to the page that sets it up', async () => {
    answer = () => json({ code: 'forbidden', reason: 'two_factor_required' }, 403)
    await mount('en')
    await click(OPEN)
    await type('318924')
    await click(CONFIRM)
    expect(dialog().querySelector('a[href="/settings/two-factor"]')).not.toBeNull()
    stillConnected()
  })

  it.each([
    ['the service is down', () => json({ code: 'external_unavailable' }, 503)],
    [
      'the network fails',
      () => {
        throw new TypeError('network')
      },
    ],
  ] as const)('never says disconnected when %s', async (_name, failure) => {
    answer = failure
    await mount('en')
    await click(OPEN)
    await type('318924')
    await click(CONFIRM)
    expect(sent).toHaveLength(1)
    expect(dialog().querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()
    stillConnected()
  })
})
