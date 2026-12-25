import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DevicesPasskeysWorkbench } from '@/app/settings/devices/devices-passkeys-workbench'
import { ToastProvider } from '@/components/ui/toast-viewport'

const render = (autoFetch: boolean) => {
  const provider = { children: h(DevicesPasskeysWorkbench, { locale: 'en', autoFetch }) }
  return renderToStaticMarkup(h(ToastProvider, provider))
}

describe('passkeys panel before the first answer', () => {
  it('does not claim the passkey service is missing while it is still being asked', () => {
    const html = render(true)
    expect(html).not.toContain('Passkey service not connected')
    expect(html).not.toContain('Pending connection')
    expect(html).toContain('Checking')
  })

  it('still says so when nothing is being asked', () => {
    expect(render(false)).toContain('Passkey service not connected')
  })
})
