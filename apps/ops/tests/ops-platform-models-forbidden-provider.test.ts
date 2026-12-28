// @vitest-environment happy-dom
// OPS /model-gateway: the database refuses openai and anthropic as providers; the panel says so and what to set instead.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformModelsPanel } from '../src/components/model-gateway/platform-models-panel'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
afterEach(() => vi.unstubAllGlobals())

async function show(locale: string, provider: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () =>
    Response.json({
      canRegister: true,
      provider,
      dataRegion: 'US',
      models: [{ key: 'm', model: 'm', registered: false }],
      endpoints: [],
      presets: [],
      presetAudit: [],
    }),
  )
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(h(PlatformModelsPanel, { locale })))
  const result = { text: host.textContent ?? '', buttons: [...host.querySelectorAll('button')].map((b) => b.textContent) }
  await act(async () => root.unmount())
  return result
}

describe('a provider this platform does not accept', () => {
  it.each(['openai', 'anthropic'])('names %s and what to set, without a button that can only fail', async (provider) => {
    const en = await show('en', provider)
    expect(en.text).toContain(`"${provider}" cannot be registered`)
    expect(en.text).toContain('AI_GATEWAY_BASE_URL, AI_GATEWAY_MODEL and AI_GATEWAY_PROVIDER')
    expect(en.buttons).not.toContain('Register for merchants')
    expect((await show('zh-CN', provider)).text).toContain(`不能登记供应商“${provider}”`)
  })

  it('keeps the register button for another provider', async () => {
    const en = await show('en', 'deepseek')
    expect(en.text).not.toContain('cannot be registered')
    expect(en.buttons).toContain('Register for merchants')
  })
})
