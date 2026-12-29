// What a new merchant is told on the photo pages, in wizard step 2 and before the first publish.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { InquiryChannelSelector } from '../src/app/onboarding/preflight/inquiry-channel-selector'
import en from '../src/app/onboarding/preflight/messages.en.json'
import { SavedSources } from '../src/app/onboarding/wizard-saved'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))

const source = (over: object) => ({
  id: '1',
  kind: 'file' as const,
  fileName: 'catalog.pdf',
  url: null,
  fileSizeBytes: 10,
  status: 'FAILED' as const,
  parseJobId: null,
  attempt: 1,
  readCode: 'NOTHING_RECOGNISED',
  factsProposed: 0,
  virusScanned: true,
  ...over,
})

describe('wizard step 2', () => {
  const html = (over: object) => renderToStaticMarkup(h(SavedSources, { locale: 'en', sources: [source(over)], busy: false, failed: false }))

  it('shows why a file gave nothing and where to go next', () => {
    const shown = html({})
    expect(shown).toContain('could be matched with certainty')
    expect(shown).toContain('href="/products/new-sku"')
    // nothing was read, so there are no facts to open
    expect(shown).not.toContain('href="/facts"')
  })

  it('shows how many facts were found', () => {
    const shown = html({ status: 'DONE', readCode: null, factsProposed: 3 })
    expect(shown).toContain('Facts found, waiting for your confirmation: 3')
    expect(shown).toContain('href="/facts"')
  })

  it('does not call an unread file read', () => {
    expect(html({ status: 'PENDING', readCode: null, fileName: 'floor.jpg' })).toContain('nothing has been read from it')
  })
})

describe('mail notice before publishing', () => {
  const noop = () => {}
  const html = (mailConfigured: boolean) =>
    renderToStaticMarkup(
      h(InquiryChannelSelector, {
        copy: en,
        phase: 'ready',
        confirmState: 'idle',
        channelsUnsaved: false,
        emailSelected: true,
        emailMode: 'instant',
        webPushSelected: false,
        activePushDeviceCount: 0,
        remindMinutes: 30,
        escalateMinutes: 120,
        mailConfigured,
        onToggleEmail: noop,
        onChangeEmailMode: noop,
        onToggleWebPush: noop,
        onChangeRemindMinutes: noop,
        onChangeEscalateMinutes: noop,
        onConfirm: noop,
        onRetry: noop,
      } as never),
    )

  it('is absent when mail is configured', () => {
    expect(html(true)).not.toContain('data-channel-gateway-notice')
    expect(html(false)).toContain('data-channel-gateway-notice')
  })
})
