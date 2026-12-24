// Page item #102 /settings/notifications: the first client render must match the server render (React error #418),
// whatever permission the browser already holds.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/settings/notifications/messages.en.json'
import { PushDevicesPanel } from '@/app/settings/notifications/push-devices-panel'

afterEach(() => vi.unstubAllGlobals())

describe('push devices panel first render', () => {
  it('does not depend on the browser permission', () => {
    const render = () => renderToString(createElement(PushDevicesPanel, { locale: 'en', copy: en }))
    const server = render()
    vi.stubGlobal('window', { Notification: { permission: 'denied' } })
    vi.stubGlobal('Notification', { permission: 'denied' })
    vi.stubGlobal('navigator', { serviceWorker: {} })
    expect(render()).toBe(server)
  })
})
