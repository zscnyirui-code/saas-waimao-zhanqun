// @vitest-environment happy-dom
// C4-08 / A5-12: next to a built-in proposal the panel shows the amount booked for the unusable model answer before it.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { Data } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AiProposeResult, aiProposeAction } from '@/app/editor/actions'
import { AiPanel } from '@/app/editor/ai-panel'

const { propose } = vi.hoisted(() => ({ propose: vi.fn<typeof aiProposeAction>() }))
vi.mock('@/app/editor/actions', () => ({ aiProposeAction: propose }))

const data: Data = { root: { props: { title: 'Synthetic page' } }, content: [] }
const builtIn = { ok: true as const, mode: 'sandbox' as const, sandbox: true, data, summary: 'New headline', changed: [], removed: [], rootChanged: false }
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  propose.mockReset()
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

async function submit(result: AiProposeResult, ui: EnabledAdminLocale) {
  propose.mockResolvedValue(result)
  const panel = h(AiPanel, { data, locale: ui === 'en' ? 'en' : 'zh-CN', onReplace: vi.fn() })
  await act(async () => root.render(h(NextIntlClientProvider, { locale: ui, messages: MESSAGES[ui], timeZone: 'UTC' }, panel)))
  const input = host.querySelector<HTMLInputElement>('#ai-instruction')
  if (!input) throw new Error('no instruction field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Change the headline')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(propose).toHaveBeenCalledTimes(1)
  return host.textContent ?? ''
}

it.each(['en', 'zh-CN'] as const)('shows the booked amount and still says that the proposal is built in (%s)', async (ui) => {
  const text = await submit(
    { ...builtIn, fallbackReason: 'output_rejected' as const, endpointKey: 'neutral-text', costMicrosUsd: 2600, costCurrency: 'USD' },
    ui,
  )
  expect(text).toContain(MESSAGES[ui].editor.aiFallbackOutputRejected)
  expect(text).toContain(MESSAGES[ui].editor.aiSandboxTag)
  expect(text).toMatch(/0\.0026/)
  expect(text).toContain('USD')
})

it.each(['en', 'zh-CN'] as const)('shows no amount when no model was charged (%s)', async (ui) => {
  const text = await submit({ ...builtIn, fallbackReason: 'gateway_error' as const }, ui)
  expect(text).toContain(MESSAGES[ui].editor.aiFallbackGatewayError)
  expect(text).not.toMatch(/0\.00|USD/)
})
