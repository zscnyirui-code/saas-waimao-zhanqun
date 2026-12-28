// @vitest-environment happy-dom
// Batch 31, D-48: an edit over the confirmation threshold is asked about, and confirming sends the same request again with
// the amount that was shown.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AiPanel } from '@/app/editor/ai-panel'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'

const propose = vi.hoisted(() => vi.fn())
vi.mock('@/app/editor/actions', () => ({ aiProposeAction: propose }))

it('offers to confirm and sends the confirmed amount', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  propose.mockResolvedValue({ ok: false, issues: ['over the threshold'], confirm: { amountMicros: '96000', thresholdMicros: '10000', currency: 'USD' } })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const data = toPuckData(demoHomePage('en'))
  await act(async () =>
    root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, h(AiPanel, { data, locale: 'en', onReplace: () => true }))),
  )
  const input = host.querySelector<HTMLInputElement>('#ai-instruction')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Change the headline')
    input?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
  expect(host.querySelector('a[href="/wallet/cost-cap"]')).not.toBeNull()
  // a question, not a refusal by review
  const box = host.querySelector('[data-ai-question]')
  expect(box?.textContent).toContain('Confirm the cost')
  expect(box?.className).not.toContain('danger')
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(host.textContent).not.toContain(MESSAGES.en.editor.aiRejected)
  await act(async () => host.querySelector<HTMLButtonElement>('button[data-ai-confirm]')?.click())
  expect(propose.mock.calls.map((c) => c.slice(1))).toEqual([
    ['Change the headline', 'en'],
    ['Change the headline', 'en', null, '96000'],
  ])
  await act(async () => root.unmount())
})
