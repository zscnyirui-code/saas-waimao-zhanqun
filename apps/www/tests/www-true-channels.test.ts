// No social network and no SMS or WhatsApp provider is connected in the product (BLOCKERS B-007, sandbox adapters only).
// Public pages must say publishing is not connected, and must not sell text messages.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getHelpArticleBySlug } from '../src/components/detail-pages/detail-pages-model'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'
import { WwwFeaturesPage } from '../src/components/www-features-page'
import { WwwHelpPage } from '../src/components/www-help-page'
import { WwwPricingPage } from '../src/components/www-pricing-page'
import { WwwRatesPage } from '../src/components/www-rates-page'

const props = (locale: string) => ({ locale, adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null })

describe.each([
  ['en', en, /not connected yet/, /\bSMS\b|WhatsApp/],
  ['zh-CN', zh, /尚未接通/, /短信|WhatsApp/],
] as const)('channels that are not connected (%s)', (locale, messages, notConnected, textMessage) => {
  it.each([
    ['features', WwwFeaturesPage],
    ['pricing', WwwPricingPage],
    ['rates', WwwRatesPage],
    ['help', WwwHelpPage],
  ] as const)('/%s says publishing is not connected and sells no text messages', (_name, Page) => {
    const html = renderToStaticMarkup(createElement(Page, props(locale)))
    expect(html).toMatch(notConnected)
    expect(html).not.toMatch(textMessage)
  })

  it('the home social card and the social help article say the same', () => {
    expect(messages.outcomes.socialBody).toMatch(notConnected)
    // the Chinese title is pinned by the locked www-ui-hero-funnel test
    if (locale === 'en') expect(messages.outcomes.socialTitle).not.toMatch(/autopilot|auto-?posting/i)
    expect(JSON.stringify(getHelpArticleBySlug('social-push', locale))).toMatch(notConnected)
  })
})
