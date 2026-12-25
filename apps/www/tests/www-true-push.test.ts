// /help must not promise phone push: nothing in the product sends one. New inquiries are shown in the console and emailed.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getHelpArticleBySlug } from '../src/components/detail-pages/detail-pages-model'
import { WwwHelpPage } from '../src/components/www-help-page'

const PROMISE = {
  'zh-CN': /实时推送|推送通知|开启.{0,12}推送|询盘推送|Web Push|PWA/,
  en: /push alerts?|push notifications?|Web Push|PWA|Push banners|Mobile Push/i,
} as const

// The one sentence allowed to name push is the one that says it is missing.
const withoutDenial = (text: string) => text.replace(/Phone push notifications are not available yet|暂不支持手机推送通知/g, '')

describe.each(['en', 'zh-CN'] as const)('phone push claim (%s)', (locale) => {
  it('/help promises no push and names the notices that exist', () => {
    const html = renderToStaticMarkup(
      createElement(WwwHelpPage, { locale, adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null }),
    )
    expect(withoutDenial(html)).not.toMatch(PROMISE[locale])
    expect(html).toMatch(locale === 'en' ? /not available yet/ : /暂不支持手机推送/)
    expect(html).toMatch(locale === 'en' ? /emailed/ : /邮件/)
  })

  it('/help/social-push promises no push', () => {
    const article = JSON.stringify(getHelpArticleBySlug('social-push', locale))
    expect(withoutDenial(article)).not.toMatch(PROMISE[locale])
    expect(article).toMatch(locale === 'en' ? /not available yet/ : /暂不支持手机推送/)
  })
})
