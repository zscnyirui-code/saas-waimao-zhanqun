// @vitest-environment happy-dom
// D5-01: independent acceptance tests for the control on /live-chat that switches on the website chat window.
// Interface these tests define: LiveChatSwitch({ locale, initialEnabled, canEdit }) in src/app/live-chat/live-chat-switch.tsx,
// a role="switch" control that saves through PUT /api/merchant/site/chat (see d5-chat-window-switch-real-flow.test.ts).
import { act, type ComponentType, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const componentPath = `${process.cwd()}/src/app/live-chat/live-chat-switch.tsx`

describe('website chat window: the switch on /live-chat', () => {
  type Props = { locale: string; initialEnabled: boolean; canEdit: boolean }
  const network = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let unmount: () => Promise<void> = async () => {}
  const control = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!
  async function mount(props: Props) {
    const { LiveChatSwitch } = (await import(/* @vite-ignore */ componentPath)) as { LiveChatSwitch: ComponentType<Props> }
    host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    unmount = async () => {
      await act(async () => root.unmount())
      host.remove()
    }
    await act(async () => root.render(h(LiveChatSwitch, props)))
  }
  const click = () => act(async () => control().click())
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', network.mockReset())
  })
  afterEach(async () => {
    await unmount()
    unmount = async () => {}
    vi.unstubAllGlobals()
  })

  it.each([
    ['en', /publish/i],
    ['zh-CN', /发布/],
  ] as const)('%s: a click saves and says the change shows after the next publish', async (locale, publishHint) => {
    network.mockResolvedValue(Response.json({ enabled: true }))
    await mount({ locale, initialEnabled: false, canEdit: true })
    expect(control().getAttribute('aria-checked')).toBe('false')
    await click()
    expect(network).toHaveBeenCalledTimes(1)
    const [url, init] = network.mock.calls[0]!
    expect([String(url), init?.method, JSON.parse(String(init?.body))]).toEqual(['/api/merchant/site/chat', 'PUT', { enabled: true }])
    expect(control().getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(publishHint)
  })

  it('a failed save shows an alert and does not pretend the window is on', async () => {
    network.mockResolvedValue(Response.json({ error: 'internal' }, { status: 500 }))
    await mount({ locale: 'en', initialEnabled: false, canEdit: true })
    await click()
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()
    expect(control().getAttribute('aria-checked')).toBe('false')
  })

  it('a member who may not edit pages cannot use the switch', async () => {
    await mount({ locale: 'en', initialEnabled: true, canEdit: false })
    expect(control().disabled).toBe(true)
    await click()
    expect(network).not.toHaveBeenCalled()
  })
})
