// Photometric files are offered as downloads, not parsed, and container loading counts are entered by the merchant,
// not estimated from carton sizes. Chinese status notes name the services in Chinese.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'
import { WwwStatusPage } from '../src/components/www-status-page'

describe('parsing and estimate claims', () => {
  it('en', () => {
    const text = JSON.stringify([en.pages.features, en.pages.cases])
    expect(text).not.toMatch(/Parses IES|photometric files, and spec|loading estimates|Upload photometrics/i)
  })

  it('zh-CN', () => {
    const text = JSON.stringify([zh.pages.features, zh.pages.cases])
    expect(text).not.toMatch(/解析 ?IES|配光文件统一解析|解析[^"。，]{0,20}配光|装(柜|箱)[^"。]{0,6}估算|估算[^"。]{0,6}装(柜|箱)/)
  })
})

describe('status probe notes in Chinese', () => {
  it('names services in Chinese', () => {
    const probe = (service: 'www' | 'admin' | 'ops' | 'storefront', key: 'comp1' | 'comp2' | 'comp3' | 'comp4') =>
      ({ service, key, status: 'ok', httpStatus: 200, latencyMs: 1, dbOk: true, checkedAt: '2026-01-01T00:00:00Z' }) as const
    const html = renderToStaticMarkup(
      createElement(WwwStatusPage, {
        locale: 'zh-CN',
        adminUrl: 'http://admin.invalid',
        skipToContentLabel: 'skip',
        languageSwitcher: null,
        liveStatus: {
          source: 'live-health-probe',
          overall: 'operational',
          checkedAt: '2026-01-01T00:00:00Z',
          probes: { comp1: probe('www', 'comp1'), comp2: probe('admin', 'comp2'), comp3: probe('ops', 'comp3'), comp4: probe('storefront', 'comp4') },
        },
      }),
    )
    expect(html).not.toMatch(/请求 (www|admin|ops|storefront)/)
    expect(html).toContain('请求商户后台')
  })
})
