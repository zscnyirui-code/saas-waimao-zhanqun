// Batch 40: server and browser ship different ICU data ("中国香港特别行政区" against "香港"), which broke hydration on
// /inquiries. The panel takes region names from one list, whatever the engine says.
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InquiryInsightPanel } from '@/components/inquiry-insight/inquiry-insight-panel'

afterEach(() => vi.unstubAllGlobals())

describe('b40 region names on both sides', () => {
  it.each([
    ['zh-CN', '中国香港特别行政区'],
    ['en', 'Hong Kong SAR China'],
  ])('%s does not depend on the engine that renders', (locale, name) => {
    const insight = { tier: 'NORMAL', reasons: [{ code: 'target_market', value: 'HK' }], country: 'HK', companyWebsite: null, language: null, timeZone: null }
    const render = () => renderToString(h(InquiryInsightPanel, { insight, locale } as never))
    const server = render()
    vi.stubGlobal('Intl', {
      ...Intl,
      DisplayNames: class {
        of() {
          return '香港'
        }
      },
    })
    expect(render()).toBe(server)
    expect(server.split(name)).toHaveLength(3)
  })
})
