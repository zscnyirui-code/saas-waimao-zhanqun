// @vitest-environment happy-dom
// C4-08: when a real model was charged and its proposals were refused, the panel shows the cost and does not say that
// no real model was used. The server answer is prepared here; its fields are the ones an accepted proposal already has.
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
const charged = {
  ok: false as const,
  issues: ['_variant is not editable by AI'],
  mode: 'gateway' as const,
  sandbox: false,
  endpointKey: 'neutral-text',
  costMicrosUsd: 2500,
}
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

async function submit(result: AiProposeResult, ui: EnabledAdminLocale = 'en') {
  propose.mockResolvedValue(result)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: ui, messages: MESSAGES[ui], timeZone: 'UTC' },
        h(AiPanel, { data, locale: ui === 'en' ? 'en' : 'zh-CN', onReplace: vi.fn() }),
      ),
    ),
  )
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

it.each(['en', 'zh-CN'] as const)('shows what the refused tries cost (%s)', async (ui) => {
  const text = await submit(charged, ui)
  expect(text).toContain('_variant is not editable by AI')
  expect(text).toMatch(/0\.0025/)
})

it.each(['en', 'zh-CN'] as const)('does not call a charged model a sandbox (%s)', async (ui) => {
  const text = await submit(charged, ui)
  expect(text).toContain('_variant is not editable by AI')
  expect(text).not.toContain(MESSAGES[ui].editor.aiSandboxNote)
  expect(text).not.toContain(MESSAGES[ui].editor.aiSandboxTag)
})

it('a refusal without a model call shows no cost', async () => {
  const text = await submit({ ok: false, issues: ['The instruction was blocked'] })
  expect(text).toContain('The instruction was blocked')
  expect(text).not.toMatch(/\$\s?\d|USD/)
})

it('a sandbox proposal is still labelled as one', async () => {
  const text = await submit({
    ok: true,
    mode: 'sandbox',
    sandbox: true,
    fallbackReason: 'no_credentials',
    data,
    summary: 'Nothing to change',
    changed: [],
    removed: [],
    rootChanged: false,
  })
  expect(text).toContain(MESSAGES.en.editor.aiSandboxNote)
})
