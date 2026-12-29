// @vitest-environment happy-dom
// Batch 44, editor: no enabled Publish without the right, one way to state AI prices and charges, a failed model call.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiPanel } from '../src/app/editor/ai-panel'
import { demoHomePage, requiredBlockIdsOf } from '../src/app/editor/demo-page'
import { EditorClient } from '../src/app/editor/editor-client'
import { MeteredTextBox } from '../src/components/ai/metered-text-box'

const answer = vi.hoisted(() => ({ value: {} as Record<string, unknown>, calls: [] as unknown[][] }))
vi.mock('@/app/editor/actions', () => ({
  aiProposeAction: async (...args: unknown[]) => {
    answer.calls.push(args)
    return answer.value
  },
  saveDraftAction: vi.fn(),
  previewAction: vi.fn(),
  publishReleaseAction: vi.fn(),
  loadThemeAction: vi.fn(async () => ({ ok: false, issues: [] })),
  themeEditAction: vi.fn(),
  saveThemeAction: vi.fn(),
}))
vi.mock('@/app/editor/ai-feedback', () => ({ AiFeedback: () => null }))
vi.mock('@/editor/hold-to-talk', () => ({ HoldToTalk: () => null }))

let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const render = async (locale: 'en' | 'zh-CN', node: unknown) => {
  const intl = { locale, messages: MESSAGES[locale], timeZone: 'UTC' }
  await act(async () => root.render(h(NextIntlClientProvider, intl as never, node as ReactNode)))
}

const data = { content: [], root: { props: {} } }
const panel = (locale: 'en' | 'zh-CN', status?: Record<string, unknown>) =>
  render(locale, h(AiPanel, { data, locale: 'en', pageId: 'p', onReplace: () => true, ...(status ? { status: status as never } : {}) }))

const ask = async () => {
  const input = host.querySelector<HTMLInputElement>('#ai-instruction') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'change it')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}

const base = { ok: true, modelCallId: null, summary: 'nothing understood', data, changed: [], removed: [], rootChanged: false }
const price = { inputUsdMicrosPerMtok: '39000000', outputUsdMicrosPerMtok: '156000000' }
const paid = { mode: 'paid', short: null, price, upTo: { amountMicros: '1170000', currency: 'MYR' } }

describe('Publish without the right to publish', () => {
  it.each(['en', 'zh-CN'] as const)('is off before the click and says who can (%s)', async (locale) => {
    ;(window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }).happyDOM.setViewport({ width: 390, height: 844 })
    const page = demoHomePage('en')
    await render(
      locale,
      h(EditorClient, {
        locale: 'en',
        uiLocale: locale,
        initialPage: page,
        requiredBlockIds: requiredBlockIdsOf(page),
        persisted: { siteId: 'site', pageId: 'aabbccdd-1010-4020-8030-abcdef012345', draftVersion: 1 },
        canEdit: true,
        canPublish: false,
      }),
    )
    const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
    const publish = button(MESSAGES[locale].editor.publish)
    expect(publish?.disabled).toBe(true)
    expect(button(MESSAGES[locale].editor.saveDraft)?.disabled).toBe(false)
    const note = host.querySelector(`#${publish?.getAttribute('aria-describedby')}`)
    expect(note?.textContent).toMatch(locale === 'en' ? /owner.*admin.*Save the draft/is : /所有者.*管理员.*保存草稿/s)
  })
})

describe('the editor AI panel', () => {
  it('says "up to" for this request before the click, in the shared words', async () => {
    await panel('en', paid)
    expect(host.querySelector('[data-ai-cost]')?.textContent).toContain('Up to MYR 1.17 per request, by the published price list.')
    expect(host.querySelector('[data-ai-cost]')?.textContent).toContain('USD 39.00 per million input tokens')
  })

  it.each([
    [1170000, 'MYR 1.17'],
    [2600, 'MYR 0.0026'],
  ])('shows a charge of %i micros as the wallet does', async (amountMicros, shown) => {
    answer.value = { ...base, mode: 'gateway', endpointKey: 'neutral-text', charge: { amountMicros, currency: 'MYR' }, rootChanged: true }
    await panel('en')
    await ask()
    expect(host.textContent).toContain(`Charged ${shown} to your wallet`)
  })

  it.each([
    ['en', /did not answer.*not charged/i],
    ['zh-CN', /没有.*没有扣费|未扣费/],
  ] as const)('says a failed call failed and cost nothing, with nothing to apply (%s)', async (locale, said) => {
    answer.value = { ...base, mode: 'sandbox', fallbackReason: 'gateway_error', charge: null }
    await panel(locale, paid)
    await ask()
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(said)
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).not.toContain(MESSAGES[locale].editor.aiApply)
    expect(host.textContent).not.toContain('nothing understood')
  })

  it('keeps a useful free proposal, labelled as the sandbox', async () => {
    answer.value = { ...base, mode: 'sandbox', fallbackReason: 'gateway_error', charge: null, rootChanged: true }
    await panel('en', paid)
    await ask()
    expect(host.textContent).toContain('not charged')
    expect(host.textContent).toContain(MESSAGES.en.editor.aiSandboxTag)
    expect(host.textContent).not.toContain(MESSAGES.en.editor.aiGatewayTag)
  })
})

describe('a stated maximum', () => {
  const raised = { amountMicros: '2500000', thresholdMicros: '0', currency: 'MYR' }
  const click = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)?.click())

  it('goes with the editor request, and a higher figure is shown for a second click', async () => {
    answer.calls.length = 0
    answer.value = { ok: false, issues: ['grown'], confirm: raised }
    await panel('en', paid)
    await ask()
    expect(answer.calls[0]?.[5]).toBe('1170000')
    expect(host.querySelector('[data-ai-cost]')?.textContent).toContain('Up to MYR 2.50 per request')
    await click('[data-ai-confirm]')
    expect(answer.calls[1]?.[4]).toBe('2500000')
  })

  it('goes with a metered box request, and the box shows the higher figure', async () => {
    const run = vi.fn(async () => ({ status: 'refused' as const, reason: 'estimate_raised', confirm: raised }))
    await render('en', h(MeteredTextBox, { locale: 'en', label: 'Write', run, status: { state: 'ready', upTo: paid.upTo, price } }))
    await click('[data-action="ai-run"]')
    expect(run.mock.calls[0]?.slice(1)).toEqual([undefined, '1170000'])
    expect(host.textContent).toContain('it can now cost up to MYR 2.5000')
    expect(host.textContent).toContain('Up to MYR 2.5000 per request')
    await click('[data-action="ai-confirm"]')
    expect(run.mock.calls[1]?.slice(1)).toEqual(['2500000', '2500000'])
  })
})
