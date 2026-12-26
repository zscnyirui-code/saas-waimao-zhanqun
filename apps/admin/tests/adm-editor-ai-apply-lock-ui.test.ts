// @vitest-environment happy-dom
// "Applied to draft" appears only when the draft really changed: a lock taken after the proposal refuses Apply.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiPanel } from '../src/app/editor/ai-panel'

const data = { content: [], root: { props: {} } }
const proposal = {
  ok: true,
  mode: 'gateway',
  sandbox: false,
  endpointKey: 'neutral-text',
  charge: { amountMicros: 2600, currency: 'USD' },
  modelCallId: null,
  summary: 's',
  data: { content: [], root: { props: { title: 'LED' } } },
  changed: [],
  removed: [],
  rootChanged: true,
}

vi.mock('@/app/editor/actions', () => ({ aiProposeAction: async () => proposal }))
vi.mock('@/app/editor/ai-feedback', () => ({ AiFeedback: () => null }))
vi.mock('@/editor/hold-to-talk', () => ({ HoldToTalk: () => null }))

describe('Apply on a locked page', () => {
  let host: HTMLElement
  let root: Root
  const onReplace = vi.fn(() => true)

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    onReplace.mockClear()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const apply = async (props: { onReplace: () => boolean; lockHolderNow: () => Promise<string | null> }) => {
    const children = h(AiPanel, { data, locale: 'en', pageId: 'p', ...props })
    await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children })))
    const input = host.querySelector<HTMLInputElement>('#ai-instruction') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'change it')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === MESSAGES.en.editor.aiApply)?.click())
  }

  it('refuses when another user took the lock, and says the proposal stays charged', async () => {
    await apply({ onReplace, lockHolderNow: async () => 'Mei' })
    expect(onReplace).not.toHaveBeenCalled()
    expect(host.querySelector('[data-ai-applied]')).toBeNull()
    expect(host.textContent).not.toContain(MESSAGES.en.editor.aiApplied)
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      'Not applied: Mei is editing this page now. The draft is unchanged. The model ran, so the proposal stays charged.',
    )
  })

  it('claims nothing when the editor refuses the change', async () => {
    await apply({ onReplace: () => false, lockHolderNow: async () => null })
    expect(host.querySelector('[data-ai-applied]')).toBeNull()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('read-only')
  })

  it('reports success when the draft changed', async () => {
    await apply({ onReplace, lockHolderNow: async () => null })
    expect(onReplace).toHaveBeenCalledWith(proposal.data)
    expect(host.querySelector('[data-ai-applied]')).not.toBeNull()
  })
})
