// C1-BLK2 第二轮区块渲染与样式（Figma 96:266 Purchase / Consult / Catalog / GlobalTrade / OverlayPanel / Showcase + 既有扩展区块语义渲染 + Site/Mobile 390px 响应式）。
// 遵循 modern-web-guidance（motion / dialog / css-layout / html / forms）：
//   - 原生 <dialog closedby="any">（不加冗余 role="dialog" / aria-modal）与 overscroll-behavior: contain
//   - 原生 <details>/<summary>、<search>、<fieldset>/<legend>、显式 <label for>
//   - 严守 E3-11（仅托管支付链接，禁收卡号）、C1-05（零第三方脚本）、C1-07（视频点击加载）、C10-03（营销订阅独立未勾选同意）、WCAG 2.2.2（跑马灯暂停钮）

import type { SiteLocale } from '@platform/core'
import type { ComponentData, Link } from '@platform/sitespec'
import type { SiteChrome } from './block-html.ts'
import { blockIconSvg } from './block-icons.ts'
import { EXAMPLE_REF, exampleProductPicture, exampleWord, pictureRow } from './example-content.ts'

export interface SiteMenuItem {
  readonly label: string
  /** empty for a heading over its own links */
  readonly href: string
  readonly children: readonly { readonly label: string; readonly href: string }[]
}

export interface Round2RenderHelpers {
  readonly escapeHtml: (value: string) => string
  readonly locale: SiteLocale
  /** Escaped, and on a right-to-left page isolated so a number and its unit keep their order. */
  readonly value: (text: string) => string
  readonly viewDetailsLabel: string
  /** "Search" in the page's language */
  readonly searchLabel?: string
  /** The merchant's own directory page at /search, when the site has one */
  readonly directoryHref?: string
  /** The product list's own words in the page's language */
  readonly catalogLabels?: { readonly count: (n: number) => string; readonly apply: string; readonly reset: string }
  /** Field names of the consult form in the page's language */
  readonly formLabels?: { readonly name: string; readonly email: string; readonly message: string; readonly close: string }
  readonly sanitizeHref: (raw: string) => string
  readonly resolveVariant: (type: string, props: Record<string, unknown>) => string
  readonly resolveLinkHref: (link: Link | undefined) => { href: string; external: boolean }
  readonly renderResolvedImage: (
    imageInput: unknown,
    opts: { isLcpCandidate?: boolean; isSecondaryHidden?: boolean; isLogo?: boolean; className?: string },
  ) => string
  readonly renderButton: (btnInput: unknown, className?: string, keepAnchor?: boolean) => string
  /** Where "inquire" leads from this page; works without a script */
  readonly inquiryHref: string
  /** The fixed words of the forms in the page's language */
  readonly words: SiteChrome
  readonly renderRichText: (docInput: unknown) => string
  readonly localizedRoute: (route: string) => string
  readonly siteMenu: () => readonly SiteMenuItem[]
  readonly whatsapp: string
  /** "Add to Basket" for a catalog item, empty when it cannot be ordered */
  readonly basketLink: (itemId: string) => string
  readonly turnstileSiteKey?: string
}

const EXTERNAL_ATTRS = ' target="_blank" rel="noopener noreferrer"'

/** The class of a chosen look; none for today's drawing */
const lookClass = (prefix: string, look: unknown, first: string): string => (typeof look === 'string' && look && look !== first ? ` ${prefix}-${look}` : '')

function renderTurnstile(h: Round2RenderHelpers): string {
  return h.turnstileSiteKey ? `<div class="cf-turnstile" data-sitekey="${h.escapeHtml(h.turnstileSiteKey)}" data-turnstile-container="true"></div>` : ''
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** The site search, as a form that works without a script */
function searchForm(blockId: string, h: Round2RenderHelpers): string {
  const qId = h.escapeHtml(`${blockId}:search-q`)
  return `<search><form method="get" action="${h.escapeHtml(h.localizedRoute('/search'))}" class="utility-search"><label for="${qId}">${h.escapeHtml(h.searchLabel ?? 'Search')}</label><input id="${qId}" name="q" type="search" autocomplete="off"><button type="submit" class="btn btn-primary">${h.escapeHtml(h.searchLabel ?? 'Search')}</button></form></search>`
}

/** Every item of the site's main menu as a column with its second level under it */
function megaMenu(name: string, h: Round2RenderHelpers): string {
  const link = (item: { label: string; href: string }) =>
    item.href ? `<a href="${h.escapeHtml(item.href)}">${h.escapeHtml(item.label)}</a>` : `<strong>${h.escapeHtml(item.label)}</strong>`
  const items = h.siteMenu().map((item) => {
    const under = item.children.map((child) => `<li>${link(child)}</li>`).join('')
    return `<li>${link(item)}${under ? `<ul>${under}</ul>` : ''}</li>`
  })
  return items.length ? `<nav class="mega-menu" aria-label="${h.escapeHtml(name)}"><ul>${items.join('')}</ul></nav>` : ''
}

function renderVideoClickPlaceholder(videoRaw: unknown, posterRaw: unknown, title: string, h: Round2RenderHelpers): string {
  const video = asRecord(videoRaw)
  const provider = asString(video.provider)
  const videoId = asString(video.videoId)
  if (!provider || !videoId) return ''
  const posterHtml = posterRaw ? h.renderResolvedImage(posterRaw, { className: 'video-poster' }) : ''
  return `<div class="video-placeholder" data-provider="${h.escapeHtml(provider)}" data-video-id="${h.escapeHtml(videoId)}">${posterHtml}<button type="button" class="btn btn-primary video-play-btn" data-video-trigger="true" aria-label="Play ${h.escapeHtml(title)}">Play video</button><p class="video-privacy-note">Video loads only after you press play.</p></div>`
}

/** The single-item blocks (Heading, Button, Icon, TextRow) share their width, spacing and alignment. */
function atomClass(kind: string, props: Record<string, unknown>, h: Round2RenderHelpers): string {
  return `block-atom atom-${kind} atom-${h.escapeHtml(asString(props.align, 'start'))} container`
}

function renderPurchase(props: Record<string, unknown>, idAttr: string, h: Round2RenderHelpers): string {
  const variant = h.resolveVariant('Purchase', props)
  const blockId = asString(props.id, 'purchase')
  const title = asString(props.title)
  const subtitle = asString(props.subtitle)
  const sku = asString(props.sku)
  const priceSummary = asString(props.priceSummary)
  const moq = asString(props.moq)
  const leadTime = asString(props.leadTime)
  const safetyNote = asString(props.paymentSafetyNote)
  const hostedCheckoutUrl = asString(props.hostedCheckoutUrl)
  const imgHtml = props.image ? `<div class="purchase-media">${h.renderResolvedImage(props.image, { className: 'purchase-img' })}</div>` : ''

  const optionsHtml = asArray(props.options)
    .map((raw, idx) => {
      const opt = asRecord(raw)
      const chips = asArray(opt.values)
        .map(
          (val, vIdx) =>
            `<label class="variant-chip"><input type="radio" name="${h.escapeHtml(blockId)}-opt-${idx}" value="${h.escapeHtml(asString(val))}"${vIdx === 0 ? ' checked' : ''}><span>${h.escapeHtml(asString(val))}</span></label>`,
        )
        .join('')
      return `<fieldset class="purchase-option-group"><legend>${h.escapeHtml(asString(opt.label))}</legend><div class="variant-chips">${chips}</div></fieldset>`
    })
    .join('')

  const termsHtml = asArray(props.terms)
    .map((raw) => {
      const term = asRecord(raw)
      return `<article class="card trade-term-card"><h3>${h.escapeHtml(asString(term.title))}</h3><p>${h.escapeHtml(asString(term.detail))}</p></article>`
    })
    .join('')

  const stepsHtml = asArray(props.steps)
    .map((raw) => {
      const step = asRecord(raw)
      const status = asString(step.status, 'upcoming')
      const meta = asString(step.meta)
      const currentAttr = status === 'current' ? ' aria-current="step"' : ''
      return `<li class="order-step is-${h.escapeHtml(status)}"${currentAttr}><span class="order-step-label">${h.escapeHtml(asString(step.label))}</span>${meta ? `<span class="order-step-meta">${h.escapeHtml(meta)}</span>` : ''}</li>`
    })
    .join('')

  const methodsHtml = asArray(props.paymentMethods)
    .map((m) => `<li class="payment-badge">${h.escapeHtml(asString(m))}</li>`)
    .join('')

  const checkoutAction = hostedCheckoutUrl
    ? `<a class="btn btn-accent" href="${h.escapeHtml(hostedCheckoutUrl)}"${EXTERNAL_ATTRS}>Proceed to hosted checkout</a>`
    : ''
  const actionsHtml = `<div class="purchase-actions">${h.renderButton(props.primaryAction, 'btn btn-primary')}${h.renderButton(props.secondaryAction, 'btn btn-secondary')}${checkoutAction}</div>`

  const summaryBits = [sku ? `SKU: ${sku}` : '', priceSummary, moq ? `MOQ: ${moq}` : '', leadTime].filter(Boolean)
  const metaHtml =
    summaryBits.length > 0
      ? `<dl class="purchase-meta">${summaryBits.map((b) => `<div class="purchase-meta-item"><dd>${h.escapeHtml(b)}</dd></div>`).join('')}</dl>`
      : ''

  let body = ''
  if (variant === 'order-tracking') {
    body = `<div class="purchase-tracking">${metaHtml}${stepsHtml ? `<ol class="order-steps">${stepsHtml}</ol>` : ''}</div>`
  } else if (variant === 'trade-terms') {
    body = `${termsHtml ? `<div class="trade-terms-grid">${termsHtml}</div>` : ''}${methodsHtml ? `<ul class="payment-methods">${methodsHtml}</ul>` : ''}`
  } else if (variant === 'sample-checkout') {
    const labels = h.formLabels ?? { name: 'Contact name', email: 'Work email', message: 'Sample model & quantity', close: 'Close' }
    const nameId = h.escapeHtml(`${blockId}:sample-name`)
    const emailId = h.escapeHtml(`${blockId}:sample-email`)
    const addrId = h.escapeHtml(`${blockId}:sample-addr`)
    const msgId = h.escapeHtml(`${blockId}:sample-msg`)
    const consentCopy = asString(props.consentText, h.words.sampleConsent)
    const submitCopy = asString(props.submitLabel, h.words.sampleSubmit)
    // beside the order form, not in it: it leaves the site and sends nothing
    const sampleCheckoutLink = hostedCheckoutUrl
      ? `<a class="btn btn-secondary" href="${h.escapeHtml(hostedCheckoutUrl)}"${EXTERNAL_ATTRS}>${h.escapeHtml(h.words.hostedCheckout)}</a>`
      : ''
    body = `<div class="sample-checkout-grid"><form method="post" action="/_api/inquiry" data-inquiry-form="true" class="sample-shipping-form"><div class="form-field"><label for="${nameId}">${h.escapeHtml(labels.name)}</label><input id="${nameId}" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${emailId}">${h.escapeHtml(labels.email)}</label><input id="${emailId}" name="email" type="email" required autocomplete="email"></div><div class="form-field"><label for="${addrId}">${h.escapeHtml(h.words.shippingAddress)}</label><textarea id="${addrId}" name="address" rows="3" required autocomplete="street-address"></textarea></div><div class="form-field"><label for="${msgId}">${h.escapeHtml(labels.message)}</label><textarea id="${msgId}" name="message" rows="2" required></textarea></div><div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${h.escapeHtml(consentCopy)}</span></label></div><p class="purchase-safety-note">${h.escapeHtml(safetyNote || h.words.hostedCheckoutNotice)}</p>${renderTurnstile(h)}<div class="purchase-actions"><button type="submit" class="btn btn-primary">${h.escapeHtml(submitCopy)}</button></div><p class="form-status" role="status" aria-live="polite"></p></form><aside class="card sample-summary">${metaHtml}${methodsHtml ? `<ul class="payment-methods">${methodsHtml}</ul>` : ''}${sampleCheckoutLink}</aside></div>`
  } else if (variant === 'quick-view') {
    const dlgId = h.escapeHtml(`${blockId}:quick-view-dialog`)
    const titleId = h.escapeHtml(`${blockId}:quick-view-title`)
    body = `<button type="button" class="btn btn-secondary" command="show-modal" commandfor="${dlgId}" data-dialog-open="${dlgId}">Quick view</button><dialog id="${dlgId}" class="site-dialog purchase-quick-dialog" closedby="any" aria-labelledby="${titleId}"><div class="dialog-header"><h3 id="${titleId}">${h.escapeHtml(title)}</h3><form method="dialog"><button type="submit" class="btn btn-secondary dialog-close" aria-label="Close">Close</button></form></div><div class="purchase-quick-body">${imgHtml}<div class="purchase-copy">${subtitle ? `<p>${h.escapeHtml(subtitle)}</p>` : ''}${metaHtml}${optionsHtml}${actionsHtml}</div></div></dialog>`
  } else if (variant === 'sticky-bar') {
    body = `<div class="purchase-sticky-inner"><div class="purchase-sticky-copy"><strong>${h.escapeHtml(title)}</strong>${metaHtml}</div>${actionsHtml}</div>`
  } else {
    body = `<div class="purchase-buy-grid">${imgHtml}<div class="purchase-copy">${subtitle ? `<p class="purchase-subtitle">${h.escapeHtml(subtitle)}</p>` : ''}${metaHtml}${optionsHtml}${actionsHtml}${methodsHtml ? `<ul class="payment-methods">${methodsHtml}</ul>` : ''}${safetyNote ? `<p class="purchase-safety-note">${h.escapeHtml(safetyNote)}</p>` : ''}</div></div>`
  }

  return `<section${idAttr} class="block-purchase purchase-${h.escapeHtml(variant)}"><div class="container"><h2>${h.escapeHtml(title)}</h2>${body}</div></section>`
}

function renderConsult(props: Record<string, unknown>, idAttr: string, h: Round2RenderHelpers): string {
  const variant = h.resolveVariant('Consult', props)
  const blockId = asString(props.id, 'consult')
  const title = asString(props.title)
  const intro = asString(props.intro)
  const submitLabel = asString(props.submitLabel, 'Send Request')
  const consentText = asString(props.consentText)
  const successMessage = asString(props.successMessage)
  const responseNote = asString(props.responseNote)

  const labels = h.formLabels ?? { name: 'Name', email: 'Work email', message: 'Details', close: 'Close' }
  const renderCoreForm = (extraHtml = ''): string => {
    const nameId = h.escapeHtml(`${blockId}:name`)
    const emailId = h.escapeHtml(`${blockId}:email`)
    const msgId = h.escapeHtml(`${blockId}:message`)
    return `<form method="post" action="/_api/inquiry" data-inquiry-form="true" data-success-message="${h.escapeHtml(successMessage)}"><div class="form-field"><label for="${nameId}">${h.escapeHtml(labels.name)}</label><input id="${nameId}" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${emailId}">${h.escapeHtml(labels.email)}</label><input id="${emailId}" name="email" type="email" required autocomplete="email"></div>${extraHtml}<div class="form-field"><label for="${msgId}">${h.escapeHtml(labels.message)}</label><textarea id="${msgId}" name="message" rows="3" required></textarea></div><div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${h.escapeHtml(consentText)}</span></label></div>${renderTurnstile(h)}<button type="submit" class="btn btn-primary">${h.escapeHtml(submitLabel)}</button>${responseNote ? `<p class="consult-note">${h.escapeHtml(responseNote)}</p>` : ''}<p class="form-status" role="status" aria-live="polite"></p></form>`
  }

  let body = ''
  if (variant === 'modal') {
    const dlgId = h.escapeHtml(`${blockId}:consult-dialog`)
    const titleId = h.escapeHtml(`${blockId}:consult-title`)
    body = `<button type="button" class="btn btn-primary" command="show-modal" commandfor="${dlgId}" data-dialog-open="${dlgId}">${h.escapeHtml(submitLabel)}</button><dialog id="${dlgId}" class="site-dialog consult-dialog" closedby="any" aria-labelledby="${titleId}"><div class="dialog-header"><h3 id="${titleId}">${h.escapeHtml(title)}</h3><form method="dialog"><button type="submit" class="btn btn-secondary dialog-close" aria-label="${h.escapeHtml(labels.close)}">${h.escapeHtml(labels.close)}</button></form></div>${intro ? `<p>${h.escapeHtml(intro)}</p>` : ''}${renderCoreForm()}</dialog>`
  } else if (variant === 'regional-sales') {
    const reps = asArray(props.salesReps)
      .map((raw) => {
        const rep = asRecord(raw)
        const photo = rep.photo ? h.renderResolvedImage(rep.photo, { className: 'rep-photo' }) : ''
        const contactUrl = asString(rep.contactUrl).trim()
        const sanitized = contactUrl ? h.sanitizeHref(contactUrl) : ''
        const href = sanitized && sanitized !== '#' ? sanitized : h.inquiryHref
        const ext = href.startsWith('https://') ? EXTERNAL_ATTRS : ''
        return `<article class="card sales-rep-card">${photo}<h3>${h.escapeHtml(asString(rep.name))}</h3><p class="rep-region">${h.escapeHtml(asString(rep.region))}</p><p class="rep-langs">${h.escapeHtml(asString(rep.languages))}</p><p class="rep-hours">${h.escapeHtml(asString(rep.hours))}</p><a class="btn btn-secondary" href="${h.escapeHtml(href)}"${ext}>Contact</a></article>`
      })
      .join('')
    body = `<div class="sales-reps-grid">${reps}</div>`
  } else if (variant === 'contact-dock') {
    const fallbackHref = h.inquiryHref
    const channels = asArray(props.channels)
      .map((raw) => {
        const ch = asRecord(raw)
        const sanitized = h.sanitizeHref(asString(ch.href))
        const href = sanitized && sanitized !== '#' ? sanitized : fallbackHref
        const ext = href.startsWith('https://') ? EXTERNAL_ATTRS : ''
        return `<li><a class="dock-link dock-${h.escapeHtml(asString(ch.kind))}" href="${h.escapeHtml(href)}"${ext}>${h.escapeHtml(asString(ch.label))}</a></li>`
      })
      .join('')
    body = `<nav aria-label="Direct contact channels" class="contact-dock-nav"><ul class="contact-dock-list">${channels || `<li><a class="btn btn-primary" href="${h.escapeHtml(fallbackHref)}">${h.escapeHtml(submitLabel)}</a></li>`}</ul></nav>`
  } else if (variant === 'callback') {
    const phoneId = h.escapeHtml(`${blockId}:phone`)
    body = renderCoreForm(
      `<div class="form-field"><label for="${phoneId}">${h.escapeHtml(h.locale === 'en' ? 'Phone number' : h.words.phone)}</label><input id="${phoneId}" name="phone" type="tel" required autocomplete="tel"></div>`,
    )
  } else if (variant === 'book-a-call') {
    const slots = asArray(props.slots)
      .map(
        (s) =>
          `<label class="slot-chip"><input type="radio" name="slot" value="${h.escapeHtml(asString(s))}" required><span>${h.escapeHtml(asString(s))}</span></label>`,
      )
      .join('')
    body = renderCoreForm(
      slots
        ? `<fieldset class="consult-slots"><legend>${h.escapeHtml(h.words.preferredCallTime)}</legend><div class="variant-chips">${slots}</div></fieldset>`
        : '',
    )
  } else if (variant === 'rfq-wizard') {
    const steps = asArray(props.wizardSteps)
      .map(
        (s, idx) =>
          `<li class="wizard-step${idx === 0 ? ' is-active' : ''}"${idx === 0 ? ' aria-current="step"' : ''}>${idx + 1}. ${h.escapeHtml(asString(s))}</li>`,
      )
      .join('')
    const qtyId = h.escapeHtml(`${blockId}:quantity`)
    body = `${steps ? `<ol class="rfq-steps">${steps}</ol>` : ''}${renderCoreForm(`<div class="form-field"><label for="${qtyId}">${h.escapeHtml(h.words.estimatedQuantity)}</label><input id="${qtyId}" name="quantity" type="text" inputmode="numeric"></div>`)}`
  } else {
    const companyId = h.escapeHtml(`${blockId}:company`)
    body = renderCoreForm(
      `<div class="form-field"><label for="${companyId}">${h.escapeHtml(h.words.companyAndWebsite)}</label><input id="${companyId}" name="company" type="text" required autocomplete="organization"></div>`,
    )
  }

  return `<section${idAttr} class="block-consult consult-${h.escapeHtml(variant)}"><div class="container"><h2>${h.escapeHtml(title)}</h2>${intro && variant !== 'modal' ? `<p class="consult-intro">${h.escapeHtml(intro)}</p>` : ''}${body}</div></section>`
}

function renderCatalog(props: Record<string, unknown>, idAttr: string, h: Round2RenderHelpers): string {
  const variant = h.resolveVariant('Catalog', props)
  const blockId = asString(props.id, 'catalog')
  const title = asString(props.title)
  const totalCount = typeof props.totalCount === 'number' ? props.totalCount : undefined
  const query = asString(props.query)
  const searchRoute = h.localizedRoute('/search')
  const own = asArray(props.items)
  // drawn, never listed: the products of this block count as products of the site
  const items =
    own.length === 0 && props.examples === true
      ? [0, 1, 2].map((n) => ({
          name: exampleWord('product', h.locale),
          specSummary: exampleWord('productText', h.locale),
          // fewer photos than cards start again from the first
          image: asArray(props.examplePictures)[n % asArray(props.examplePictures).length] ?? exampleProductPicture(n, h.locale),
          link: { kind: 'inquiry' },
        }))
      : own

  let body = ''
  if (variant === 'filter-sidebar') {
    const groups = asArray(props.filterGroups)
      .map((raw) => {
        const g = asRecord(raw)
        const key = asString(g.key)
        const opts = asArray(g.options)
          .map((o, idx) => {
            const optId = h.escapeHtml(`${blockId}:${key}:${idx}`)
            return `<label class="filter-option" for="${optId}"><input id="${optId}" type="checkbox" name="${h.escapeHtml(key)}" value="${h.escapeHtml(asString(o))}"><span>${h.escapeHtml(asString(o))}</span></label>`
          })
          .join('')
        return `<fieldset class="catalog-filter-group"><legend>${h.escapeHtml(asString(g.name))}</legend>${opts}</fieldset>`
      })
      .join('')
    const cards = items
      .map((raw) => {
        const item = asRecord(raw)
        const img = item.image ? h.renderResolvedImage(item.image, { className: 'card-img' }) : ''
        const spec = asString(item.specSummary)
        const moq = asString(item.moq)
        return `<article class="card catalog-card">${img}<h3>${h.escapeHtml(asString(item.name))}</h3>${spec ? `<p>${h.value(spec)}</p>` : ''}${moq ? `<p class="catalog-moq">MOQ: ${h.value(moq)}</p>` : ''}${h.basketLink(asString(item.id))}</article>`
      })
      .join('')
    const words = h.catalogLabels ?? { count: (n: number) => `${n} products`, apply: 'Apply filters', reset: 'Reset' }
    const count = totalCount !== undefined && totalCount > 0 ? `<p class="catalog-count">${h.escapeHtml(words.count(totalCount))}</p>` : ''
    // the list filters itself on its own address; reset goes back to the directory when the site has one
    // on Chinese pages "Reset" is held by a locked test; a section added from the library says it in Chinese
    const reset = props.examples !== true ? words.reset : h.locale === 'zh-CN' || h.locale === 'zh-TW' ? '重置' : words.reset
    body = groups
      ? `<div class="catalog-layout"><search class="catalog-sidebar"><form method="get" data-catalog-filter="true">${count}${groups}<div class="filter-actions"><button type="submit" class="btn btn-primary">${h.escapeHtml(words.apply)}</button><a class="btn btn-secondary" href="${h.escapeHtml(h.directoryHref ?? '?')}">${h.escapeHtml(reset)}</a></div></form></search><div class="card-grid">${cards}</div></div>`
      : `${count}<div class="card-grid">${cards}</div>`
  } else if (variant === 'pagination') {
    const cur = typeof props.currentPage === 'number' ? props.currentPage : 1
    const tot = Math.max(cur, typeof props.totalPages === 'number' ? props.totalPages : 1)
    const pages: string[] = []
    for (let p = 1; p <= Math.min(tot, 10); p++) {
      pages.push(`<li><a class="page-link${p === cur ? ' is-current' : ''}" href="?page=${p}"${p === cur ? ' aria-current="page"' : ''}>${p}</a></li>`)
    }
    body = `<nav aria-label="Pagination" class="catalog-pagination"><ol class="pagination-list">${cur > 1 ? `<li><a class="page-link" href="?page=${cur - 1}">Prev</a></li>` : ''}${pages.join('')}${cur < tot ? `<li><a class="page-link" href="?page=${cur + 1}">Next</a></li>` : ''}</ol>${totalCount !== undefined ? `<p class="catalog-count">${totalCount} items</p>` : ''}</nav>`
  } else if (variant === 'no-results') {
    const sug = asArray(props.suggestions)
      .map(
        (s) => `<li><a class="suggestion-chip" href="${h.escapeHtml(searchRoute)}?q=${encodeURIComponent(asString(s))}">${h.escapeHtml(asString(s))}</a></li>`,
      )
      .join('')
    body = `<div class="catalog-empty">${query ? `<p>No products match "${h.escapeHtml(query)}".</p>` : '<p>No matching products found.</p>'}${props.emptyAction ? h.renderButton(props.emptyAction, 'btn btn-primary') : ''}${sug ? `<ul class="suggestion-list">${sug}</ul>` : ''}</div>`
  } else if (variant === 'buyer-reviews') {
    const revs = asArray(props.reviews)
      .map((raw) => {
        const r = asRecord(raw)
        const rating = typeof r.rating === 'number' ? Math.max(1, Math.min(5, Math.trunc(r.rating))) : 5
        // nobody has said this yet, so there is no rating and no order behind it
        const example = r.evidenceRef === EXAMPLE_REF
        const stars = example ? '' : `<p class="review-rating" aria-label="${rating} out of 5 stars">${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</p>`
        return `<article class="card review-card">${stars}<blockquote>${h.escapeHtml(asString(r.quote))}</blockquote><p class="review-author"><strong>${h.escapeHtml(asString(r.authorName))}</strong> · ${h.escapeHtml(asString(r.company))}${example ? '' : ' <span class="verified-badge">Verified order</span>'}</p></article>`
      })
      .join('')
    body = `<div class="reviews-grid">${revs}</div>`
  } else if (variant === 'compare-tray') {
    const chips = items
      .map((raw) => {
        const item = asRecord(raw)
        return `<li class="compare-chip">${h.escapeHtml(asString(item.name))}</li>`
      })
      .join('')
    body = `<aside class="compare-tray-bar" aria-label="Compare tray"><ul class="compare-chips">${chips}</ul><a class="btn btn-primary" href="${h.escapeHtml(h.inquiryHref)}">Compare &amp; request quote</a></aside>`
  } else {
    const rows = items
      .map((raw) => {
        const item = asRecord(raw)
        const img = item.image ? h.renderResolvedImage(item.image, { className: 'card-img' }) : ''
        const link = item.link && typeof item.link === 'object' ? h.resolveLinkHref(item.link as Link) : null
        return `<article class="card catalog-list-item">${img}<div class="catalog-list-body"><h3>${h.escapeHtml(asString(item.name))}</h3>${item.specSummary ? `<p>${h.value(asString(item.specSummary))}</p>` : ''}${item.priceHint ? `<p class="catalog-price">${h.escapeHtml(asString(item.priceHint))}</p>` : ''}${link ? `<a class="btn btn-secondary" href="${h.escapeHtml(link.href)}"${link.external ? EXTERNAL_ATTRS : ''}>${h.escapeHtml(h.viewDetailsLabel)}</a>` : ''}${h.basketLink(asString(item.id))}</div></article>`
      })
      .join('')
    body = `<div class="catalog-list">${rows}</div>`
  }

  return `<section${idAttr} class="block-catalog catalog-${h.escapeHtml(variant)}"><div class="container">${title ? `<h2>${h.escapeHtml(title)}</h2>` : ''}${body}</div></section>`
}

function renderGlobalTrade(props: Record<string, unknown>, idAttr: string, h: Round2RenderHelpers): string {
  const variant = h.resolveVariant('GlobalTrade', props)
  const blockId = asString(props.id, 'global-trade')
  const title = asString(props.title)
  const intro = asString(props.intro)
  const imgHtml = props.image ? h.renderResolvedImage(props.image, { className: 'trade-img' }) : ''
  const actionHtml = props.action ? h.renderButton(props.action, 'btn btn-primary') : ''

  let body = ''
  if (variant === 'certificate-verify') {
    const certs = asArray(props.certificates)
      .map((raw) => {
        const c = asRecord(raw)
        const rawUrl = asString(c.verifyUrl).trim()
        const cleanUrl = rawUrl ? h.sanitizeHref(rawUrl) : ''
        const verifyHtml =
          cleanUrl && cleanUrl !== '#' ? `<a class="btn btn-secondary" href="${h.escapeHtml(cleanUrl)}"${EXTERNAL_ATTRS}>Verify at issuer</a>` : ''
        return `<article class="card cert-verify-card"><h3>${h.escapeHtml(asString(c.name))}</h3><p class="cert-issuer">${h.escapeHtml(asString(c.issuer))}</p><p class="cert-number">${h.escapeHtml(asString(c.number))}</p>${verifyHtml}</article>`
      })
      .join('')
    const example = `<article class="card cert-verify-card"><h3>${h.escapeHtml(exampleWord('certificate', h.locale))}</h3><p class="cert-issuer">${h.escapeHtml(exampleWord('certificateIssuer', h.locale))}</p><p class="cert-number">${h.escapeHtml(exampleWord('certificateNumber', h.locale))}</p></article>`
    body = `<div class="cert-verify-grid">${certs || (props.examples === true ? example.repeat(3) : '')}</div>`
  } else if (variant === 'factory-tour') {
    const videoHtml = props.video ? renderVideoClickPlaceholder(props.video, props.videoPoster, title, h) : imgHtml
    body = `<div class="factory-tour-wrap">${videoHtml}${actionHtml}</div>`
  } else if (variant === 'oem-configurator') {
    const groups = asArray(props.configOptions)
      .map((raw, idx) => {
        const g = asRecord(raw)
        const choices = asArray(g.choices)
          .map(
            (ch, cIdx) =>
              `<label class="variant-chip"><input type="radio" name="${h.escapeHtml(blockId)}-cfg-${idx}" value="${h.escapeHtml(asString(ch))}"${cIdx === 0 ? ' checked' : ''}><span>${h.escapeHtml(asString(ch))}</span></label>`,
          )
          .join('')
        return `<fieldset class="oem-config-group"><legend>${h.escapeHtml(asString(g.label))}</legend><div class="variant-chips">${choices}</div></fieldset>`
      })
      .join('')
    body = `<div class="oem-config-grid">${imgHtml}<div class="oem-config-controls">${groups}${actionHtml}</div></div>`
  } else if (variant === 'distributor-program') {
    const labels = h.formLabels ?? { name: 'Contact name', email: 'Work email', message: 'Target region & annual volume', close: 'Close' }
    const nameId = h.escapeHtml(`${blockId}:dist-name`)
    const companyId = h.escapeHtml(`${blockId}:dist-company`)
    const emailId = h.escapeHtml(`${blockId}:dist-email`)
    const msgId = h.escapeHtml(`${blockId}:dist-message`)
    const consent = asString(props.consentText, h.words.distributorConsent)
    const submitLabel = asString(props.submitLabel, h.words.distributorSubmit)
    body = `<form method="post" action="/_api/inquiry" data-inquiry-form="true" class="distributor-form"><div class="form-field"><label for="${nameId}">${h.escapeHtml(labels.name)}</label><input id="${nameId}" name="name" type="text" required autocomplete="name"></div><div class="form-field"><label for="${companyId}">${h.escapeHtml(h.words.company)}</label><input id="${companyId}" name="company" type="text" required autocomplete="organization"></div><div class="form-field"><label for="${emailId}">${h.escapeHtml(labels.email)}</label><input id="${emailId}" name="email" type="email" required autocomplete="email"></div><div class="form-field"><label for="${msgId}">${h.escapeHtml(labels.message)}</label><textarea id="${msgId}" name="message" rows="3" required></textarea></div><div class="form-consent"><label><input type="checkbox" name="consent" required> <span>${h.escapeHtml(consent)}</span></label></div>${renderTurnstile(h)}<button type="submit" class="btn btn-primary">${h.escapeHtml(submitLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form>`
  } else if (variant === 'export-map') {
    const regions = asArray(props.regions)
      .map((r) => `<li class="region-tag">${h.escapeHtml(asString(r))}</li>`)
      .join('')
    body = `${imgHtml}${regions ? `<ul class="region-list">${regions}</ul>` : ''}`
  } else {
    const checks = asArray(props.checkpoints)
      .map((raw, idx) => {
        const cp = asRecord(raw)
        return `<li class="card trade-checkpoint"><span class="checkpoint-num">${idx + 1}</span><h3>${h.escapeHtml(asString(cp.title))}</h3><p>${h.escapeHtml(asString(cp.detail))}</p></li>`
      })
      .join('')
    body = `${imgHtml}${checks ? `<ol class="trade-checkpoints">${checks}</ol>` : ''}${actionHtml}`
  }

  return `<section${idAttr} class="block-global-trade global-trade-${h.escapeHtml(variant)}"><div class="container"><h2>${h.escapeHtml(title)}</h2>${intro ? `<p class="trade-intro">${h.escapeHtml(intro)}</p>` : ''}${body}</div></section>`
}

function renderOverlayPanel(props: Record<string, unknown>, idAttr: string, h: Round2RenderHelpers): string {
  const variant = h.resolveVariant('OverlayPanel', props)
  const blockId = asString(props.id, 'overlay')
  const title = asString(props.title)
  const triggerLabel = asString(props.triggerLabel, 'Open')
  const closeLabel = asString(props.closeLabel, 'Close')
  const desc = asString(props.description)
  const dlgId = h.escapeHtml(`${blockId}:dialog`)
  const titleId = h.escapeHtml(`${blockId}:title`)

  let body = ''
  if (variant === 'toasts') {
    const toasts = asArray(props.items)
      .map((raw) => {
        const it = asRecord(raw)
        const tone = asString(it.tone, 'info')
        return `<div class="toast-item toast-${h.escapeHtml(tone)}" role="status" aria-live="polite"><strong>${h.escapeHtml(asString(it.label))}</strong>${it.caption ? `<p>${h.escapeHtml(asString(it.caption))}</p>` : ''}</div>`
      })
      .join('')
    body = `<div class="toast-stack">${toasts}</div>`
  } else if (variant === 'language-currency') {
    const popId = h.escapeHtml(`${blockId}:popover`)
    const currs = asArray(props.currencies)
      .map((c) => `<li><span class="currency-option">${h.escapeHtml(asString(c))}</span></li>`)
      .join('')
    body = `<button type="button" class="btn btn-secondary" popovertarget="${popId}">${h.escapeHtml(triggerLabel)}</button><div id="${popId}" popover="auto" class="site-popover"><h3>${h.escapeHtml(title)}</h3>${currs ? `<ul class="currency-list">${currs}</ul>` : ''}</div>`
  } else {
    let dialogInner = ''
    if (variant === 'subscribe-popup') {
      const emailId = h.escapeHtml(`${blockId}:sub-email`)
      const consent = asString(props.subscribeConsentText, 'I agree to receive marketing emails. I can unsubscribe at any time.')
      const btnLabel = asString(props.subscribeButtonLabel, 'Subscribe')
      dialogInner = `<form method="post" action="/_api/subscribe" data-subscribe-form="true"><div class="form-field"><label for="${emailId}">Email</label><input id="${emailId}" name="email" type="email" required autocomplete="email"></div><div class="form-consent"><label><input type="checkbox" name="marketing_consent" required> <span>${h.escapeHtml(consent)}</span></label></div><button type="submit" class="btn btn-primary">${h.escapeHtml(btnLabel)}</button><p class="form-status" role="status" aria-live="polite"></p></form>`
    } else if (variant === 'video-modal') {
      dialogInner = renderVideoClickPlaceholder(props.video, props.videoPoster, title, h)
    } else if (variant === 'search') {
      dialogInner = searchForm(blockId, h)
    } else if (variant === 'lightbox') {
      const imgs = asArray(props.items)
        .map((raw) => {
          const it = asRecord(raw)
          const img = it.image ? h.renderResolvedImage(it.image, { className: 'lightbox-img' }) : ''
          return `<figure>${img}<figcaption>${h.escapeHtml(asString(it.caption || it.label))}</figcaption></figure>`
        })
        .join('')
      dialogInner = `<div class="lightbox-gallery">${imgs}</div>`
    } else {
      const links = asArray(props.items)
        .map((raw) => {
          const it = asRecord(raw)
          const link = it.link && typeof it.link === 'object' ? h.resolveLinkHref(it.link as Link) : null
          const labelHtml = h.escapeHtml(asString(it.label))
          return link?.href && link.href !== '#'
            ? `<li><a href="${h.escapeHtml(link.href)}"${link.external ? EXTERNAL_ATTRS : ''}>${labelHtml}</a></li>`
            : `<li><span>${labelHtml}</span></li>`
        })
        .join('')
      dialogInner = `<nav aria-label="Mobile menu"><ul class="mobile-menu-list">${links}</ul></nav>`
    }
    body = `<button type="button" class="btn btn-secondary" command="show-modal" commandfor="${dlgId}" data-dialog-open="${dlgId}">${h.escapeHtml(triggerLabel)}</button><dialog id="${dlgId}" class="site-dialog overlay-dialog-${h.escapeHtml(variant)}" closedby="any" aria-labelledby="${titleId}"><div class="dialog-header"><h3 id="${titleId}">${h.escapeHtml(title)}</h3><form method="dialog"><button type="submit" class="btn btn-secondary dialog-close">${h.escapeHtml(closeLabel)}</button></form></div>${desc ? `<p>${h.escapeHtml(desc)}</p>` : ''}${dialogInner}</dialog>`
  }

  return `<section${idAttr} class="block-overlay-panel overlay-panel-${h.escapeHtml(variant)}"><div class="container">${body}</div></section>`
}

function renderShowcase(props: Record<string, unknown>, idAttr: string, h: Round2RenderHelpers): string {
  const variant = h.resolveVariant('Showcase', props)
  const blockId = asString(props.id, 'showcase')
  const title = asString(props.title)
  const intro = asString(props.intro)
  const actionHtml = props.action ? h.renderButton(props.action, 'btn btn-primary') : ''

  let body = ''
  if (variant === 'logo-marquee') {
    const items = asArray(props.logos)
      .map((raw) => {
        const logo = asRecord(raw)
        const img = logo.image ? h.renderResolvedImage(logo.image, { isLogo: true, className: 'marquee-logo' }) : ''
        return `<li class="marquee-item">${img}<span>${h.escapeHtml(asString(logo.name))}</span></li>`
      })
      .join('')
    body = `<div class="marquee-viewport" data-marquee-root="true"><ul class="marquee-track">${items}</ul></div><div class="marquee-controls"><button type="button" class="btn btn-secondary marquee-toggle" data-marquee-toggle="true" aria-pressed="false">Pause</button></div>`
  } else if (variant === 'before-after') {
    const rangeId = h.escapeHtml(`${blockId}:compare`)
    const beforeImg = props.beforeImage ? h.renderResolvedImage(props.beforeImage, { className: 'ba-img ba-before' }) : ''
    const afterImg = props.afterImage ? h.renderResolvedImage(props.afterImage, { className: 'ba-img ba-after' }) : ''
    body = `<div class="before-after-stage" style="--compare-pos: 50%"><figure class="ba-pane">${beforeImg}<figcaption>${h.escapeHtml(asString(props.beforeLabel, 'Before'))}</figcaption></figure><figure class="ba-pane">${afterImg}<figcaption>${h.escapeHtml(asString(props.afterLabel, 'After'))}</figcaption></figure><div class="ba-slider-wrap"><label for="${rangeId}">Compare before and after</label><input id="${rangeId}" type="range" min="0" max="100" value="50" data-before-after-range="true"></div></div>`
  } else if (variant === 'event-countdown') {
    const iso = asString(props.eventDateIso)
    const loc = asString(props.eventLocation)
    // words in place of a date have nothing to count down to
    const when = !iso
      ? ''
      : Number.isNaN(Date.parse(iso))
        ? `<p class="event-time">${h.escapeHtml(iso)}</p>`
        : `<time class="event-time" datetime="${h.escapeHtml(iso)}" data-countdown-target="${h.escapeHtml(iso)}">${h.escapeHtml(iso)}</time>`
    body = `<div class="countdown-banner">${loc ? `<p class="event-location">${h.escapeHtml(loc)}</p>` : ''}${when}<dl class="countdown-units"><div><dt>Days</dt><dd data-cd-days>--</dd></div><div><dt>Hours</dt><dd data-cd-hours>--</dd></div><div><dt>Min</dt><dd data-cd-min>--</dd></div><div><dt>Sec</dt><dd data-cd-sec>--</dd></div></dl>${actionHtml}</div>`
  } else if (variant === 'press-awards') {
    const awards = asArray(props.awards)
      .map((raw) => {
        const a = asRecord(raw)
        return `<li class="card award-item"><span class="award-year">${h.escapeHtml(asString(a.year))}</span><h3>${h.escapeHtml(asString(a.title))}</h3><p>${h.escapeHtml(asString(a.issuer))}</p></li>`
      })
      .join('')
    body = `<ol class="awards-list">${awards}</ol>`
  } else if (variant === 'tabs') {
    const tabs = asArray(props.tabs)
    const buttons = tabs
      .map((raw, idx) => {
        const t = asRecord(raw)
        const tabId = h.escapeHtml(`${blockId}-tab-${idx}`)
        const panelId = h.escapeHtml(`${blockId}-panel-${idx}`)
        return `<button type="button" role="tab" id="${tabId}" aria-selected="${idx === 0 ? 'true' : 'false'}" aria-controls="${panelId}" class="tab-btn${idx === 0 ? ' is-active' : ''}">${h.escapeHtml(asString(t.label))}</button>`
      })
      .join('')
    const panels = tabs
      .map((raw, idx) => {
        const t = asRecord(raw)
        const tabId = h.escapeHtml(`${blockId}-tab-${idx}`)
        const panelId = h.escapeHtml(`${blockId}-panel-${idx}`)
        const bullets = asArray(t.bullets)
          .map((b) => `<li>${h.escapeHtml(asString(b))}</li>`)
          .join('')
        return `<div role="tabpanel" id="${panelId}" aria-labelledby="${tabId}" class="tab-panel"${idx === 0 ? '' : ' hidden'}><h3>${h.escapeHtml(asString(t.heading))}</h3>${bullets ? `<ul>${bullets}</ul>` : ''}</div>`
      })
      .join('')
    body = `<div class="tabs-widget" data-tab-root="true"><div role="tablist" class="tabs-list" data-tab-list="true">${buttons}</div>${panels}</div>`
  } else {
    const videoHtml = renderVideoClickPlaceholder(props.video, props.videoPoster, title || 'Testimonial video', h)
    const quote = asString(props.quote)
    const author = asString(props.author)
    body = `<div class="video-testimonial-grid">${videoHtml}<div class="testimonial-copy">${quote ? `<blockquote>${h.escapeHtml(quote)}</blockquote>` : ''}${author ? `<p class="testimonial-author">${h.escapeHtml(author)}</p>` : ''}</div></div>`
  }

  return `<section${idAttr} class="block-showcase showcase-${h.escapeHtml(variant)}"><div class="container">${title ? `<h2>${h.escapeHtml(title)}</h2>` : ''}${intro ? `<p class="showcase-intro">${h.escapeHtml(intro)}</p>` : ''}${body}</div></section>`
}

export function renderRound2OrExtendedBlock(block: ComponentData, idAttr: string, h: Round2RenderHelpers): string | null {
  const props = asRecord(block.props)
  const blockId = asString(props.id, block.type.toLowerCase())

  switch (block.type) {
    case 'Purchase':
      return renderPurchase(props, idAttr, h)
    case 'Consult':
      return renderConsult(props, idAttr, h)
    case 'Catalog':
      return renderCatalog(props, idAttr, h)
    case 'GlobalTrade':
      return renderGlobalTrade(props, idAttr, h)
    case 'OverlayPanel':
      return renderOverlayPanel(props, idAttr, h)
    case 'Showcase':
      return renderShowcase(props, idAttr, h)
    case 'Accordion': {
      const title = asString(props.title)
      const allowMultiple = props.allowMultiple === true
      const groupAttr = allowMultiple ? '' : ` name="${h.escapeHtml(blockId)}"`
      const items = asArray(props.items)
        .map((raw) => {
          const item = asRecord(raw)
          const openAttr = item.defaultOpen === true ? ' open' : ''
          return `<details class="accordion-item"${groupAttr}${openAttr}><summary>${h.escapeHtml(asString(item.heading))}</summary><div class="accordion-body">${h.renderRichText(item.body)}</div></details>`
        })
        .join('')
      return `<section${idAttr} class="block-accordion"><div class="container">${title ? `<h2>${h.escapeHtml(title)}</h2>` : ''}${items}</div></section>`
    }
    case 'Tabs': {
      const title = asString(props.title)
      const items = asArray(props.items)
      const buttons = items
        .map((raw, idx) => {
          const item = asRecord(raw)
          const tabId = h.escapeHtml(`${blockId}-tab-${idx}`)
          const panelId = h.escapeHtml(`${blockId}-panel-${idx}`)
          return `<button type="button" role="tab" id="${tabId}" aria-selected="${idx === 0 ? 'true' : 'false'}" aria-controls="${panelId}" class="tab-btn${idx === 0 ? ' is-active' : ''}">${h.escapeHtml(asString(item.label))}</button>`
        })
        .join('')
      const panels = items
        .map((raw, idx) => {
          const item = asRecord(raw)
          const tabId = h.escapeHtml(`${blockId}-tab-${idx}`)
          const panelId = h.escapeHtml(`${blockId}-panel-${idx}`)
          return `<div role="tabpanel" id="${panelId}" aria-labelledby="${tabId}" class="tab-panel prose"${idx === 0 ? '' : ' hidden'}>${h.renderRichText(item.content)}</div>`
        })
        .join('')
      return `<section${idAttr} class="block-tabs"><div class="container">${title ? `<h2>${h.escapeHtml(title)}</h2>` : ''}<div class="tabs-widget" data-tab-root="true"><div role="tablist" class="tabs-list" data-tab-list="true">${buttons}</div>${panels}</div></div></section>`
    }
    case 'Header': {
      const variant = h.resolveVariant('Header', props)
      const brand = asString(props.brandName, 'Manufacturer')
      const cta = props.ctaLabel && props.ctaLink ? h.renderButton({ label: props.ctaLabel, link: props.ctaLink }, 'btn btn-primary') : ''
      const search = variant === 'with-search' ? searchForm(asString(props.id, 'header'), h) : ''
      const menu = variant === 'mega-menu' ? megaMenu(brand, h) : ''
      return `<header${idAttr} class="block-header header-${h.escapeHtml(variant)}"><div class="container header-inner"><strong class="header-brand">${h.escapeHtml(brand)}</strong>${search}${cta}${menu}</div></header>`
    }
    case 'Footer': {
      const variant = h.resolveVariant('Footer', props)
      const summary = asString(props.companySummary)
      return `<footer${idAttr} class="block-footer footer-${h.escapeHtml(variant)}"><div class="container">${summary ? `<p>${h.escapeHtml(summary)}</p>` : ''}</div></footer>`
    }
    case 'VariantSelector': {
      const title = asString(props.title)
      const attrLabel = asString(props.attributeLabel, 'Variant')
      const opts = asArray(props.options)
        .map((raw, idx) => {
          const opt = asRecord(raw)
          return `<label class="variant-chip"><input type="radio" name="${h.escapeHtml(blockId)}-var" value="${h.escapeHtml(asString(opt.code))}"${idx === 0 ? ' checked' : ''}><span>${h.escapeHtml(asString(opt.label))}</span></label>`
        })
        .join('')
      return `<section${idAttr} class="block-variant-selector"><div class="container">${title ? `<h2>${h.escapeHtml(title)}</h2>` : ''}<fieldset class="purchase-option-group"><legend>${h.escapeHtml(attrLabel)}</legend><div class="variant-chips">${opts}</div></fieldset></div></section>`
    }
    case 'CompanyTimeline': {
      const title = asString(props.title)
      const items = asArray(props.milestones)
        .map((raw) => {
          const m = asRecord(raw)
          const words = `<h3>${h.escapeHtml(asString(m.headline))}</h3>${m.detail ? `<p>${h.escapeHtml(asString(m.detail))}</p>` : ''}`
          return `<li class="card timeline-item"><span class="timeline-year">${h.escapeHtml(asString(m.year))}</span>${props.look === 'year-line' ? `<div class="timeline-body">${words}</div>` : words}</li>`
        })
        .join('')
      return `<section${idAttr} class="block-company-timeline${h.escapeHtml(lookClass('company-timeline', props.look, 'stacked'))}"><div class="container"><h2>${h.escapeHtml(title)}</h2><ol class="timeline-list">${items}</ol></div></section>`
    }
    case 'CustomerLogos': {
      const title = asString(props.title)
      const items = asArray(props.items)
        .map((raw) => {
          const it = asRecord(raw)
          const img = it.logo ? h.renderResolvedImage(it.logo, { isLogo: true, className: 'partner-logo' }) : ''
          return `<li class="partner-logo-item">${img}<span>${h.escapeHtml(asString(it.partnerName))}</span></li>`
        })
        .join('')
      if (!items) return ''
      const logoLook = lookClass('customer-logos', props.look, 'plain-list')
      return `<section${idAttr} class="block-customer-logos${h.escapeHtml(logoLook)}"><div class="container">${title ? `<h2>${h.escapeHtml(title)}</h2>` : ''}<ul class="partner-logos-grid"${props.examples === true && !logoLook ? pictureRow(asArray(props.items).length, 'logos') : ''}>${items}</ul></div></section>`
    }
    case 'Testimonials': {
      const title = asString(props.title)
      const items = asArray(props.items)
        .map((raw) => {
          const t = asRecord(raw)
          return `<article class="card testimonial-card"><blockquote>${h.escapeHtml(asString(t.quote))}</blockquote><p class="testimonial-author"><strong>${h.escapeHtml(asString(t.authorName))}</strong> · ${h.escapeHtml(asString(t.company))}${t.country ? ` (${h.escapeHtml(asString(t.country))})` : ''}</p></article>`
        })
        .join('')
      if (!items) return ''
      return `<section${idAttr} class="block-testimonials${h.escapeHtml(lookClass('testimonials', props.look, 'cards'))}"><div class="container">${title ? `<h2>${h.escapeHtml(title)}</h2>` : ''}<div class="card-grid">${items}</div></div></section>`
    }
    case 'TradeShows': {
      const variant = h.resolveVariant('TradeShows', props)
      const title = asString(props.title)
      const items = asArray(props.events)
        .map((raw) => {
          const ev = asRecord(raw)
          return `<li class="card trade-show-card"><h3>${h.escapeHtml(asString(ev.name))}</h3><p>${h.escapeHtml(asString(ev.city))} · ${h.escapeHtml(asString(ev.dateRange))}${ev.boothNumber ? ` · Booth ${h.escapeHtml(asString(ev.boothNumber))}` : ''}</p></li>`
        })
        .join('')
      return `<section${idAttr} class="block-trade-shows trade-shows-${h.escapeHtml(variant)}"><div class="container"><h2>${h.escapeHtml(title)}</h2><ul class="trade-shows-list">${items}</ul></div></section>`
    }
    case 'TeamGrid': {
      const variant = h.resolveVariant('TeamGrid', props)
      const title = asString(props.title)
      const items = asArray(props.members)
        .map((raw, at) => {
          const m = asRecord(raw)
          const photo = m.photo ? h.renderResolvedImage(m.photo, { className: 'team-photo' }) : ''
          const words = `<h3>${h.escapeHtml(asString(m.name))}</h3><p class="team-role">${h.escapeHtml(asString(m.role))}</p>${m.bio ? `<p>${h.escapeHtml(asString(m.bio))}</p>` : ''}`
          // where the words stand beside the picture they are one part
          return `<article class="card team-card">${photo}${photo && (variant === 'sales-contacts' || (at === 0 && variant === 'leader-quote')) ? `<div class="team-words">${words}</div>` : words}</article>`
        })
        .join('')
      return `<section${idAttr} class="block-team-grid team-grid-${h.escapeHtml(variant)}"><div class="container"><h2>${h.escapeHtml(title)}</h2><div class="card-grid">${items}</div></div></section>`
    }
    case 'ArticleList': {
      const variant = h.resolveVariant('ArticleList', props)
      const title = asString(props.title)
      const limit = typeof props.limit === 'number' ? props.limit : 24
      const items = asArray(props.items)
        .slice(0, limit)
        .map((raw) => {
          const item = asRecord(raw)
          const img = item.image ? h.renderResolvedImage(item.image, { className: 'card-img' }) : ''
          const link = item.link && typeof item.link === 'object' ? h.resolveLinkHref(item.link as Link) : null
          const name = h.escapeHtml(asString(item.title))
          return `<article class="card">${img}<div class="card-body"><h3>${link ? `<a href="${h.escapeHtml(link.href)}"${link.external ? EXTERNAL_ATTRS : ''}>${name}</a>` : name}</h3>${item.summary ? `<p>${h.escapeHtml(asString(item.summary))}</p>` : ''}</div></article>`
        })
        .join('')
      return `<section${idAttr} class="block-article-list article-list-${h.escapeHtml(variant)}"><div class="container"><h2>${h.escapeHtml(title)}</h2>${items ? `<div class="card-grid">${items}</div>` : ''}</div></section>`
    }
    case 'Heading': {
      const text = asString(props.text)
      if (!text) return ''
      const level = props.level === 'h3' || props.level === 'h4' ? props.level : 'h2'
      return `<${level}${idAttr} class="${atomClass('heading', props, h)}">${h.escapeHtml(text)}</${level}>`
    }
    case 'Button': {
      const style = props.style === 'secondary' || props.style === 'accent' ? props.style : 'primary'
      // the button block keeps the in-page address; the shell answers it with a link to the form where the page has none
      const btn = h.renderButton(props.action, `btn btn-${style}`, true)
      return btn ? `<div${idAttr} class="${atomClass('button', props, h)}">${btn}</div>` : ''
    }
    case 'Icon': {
      const svg = blockIconSvg(asString(props.icon))
      return svg ? `<div${idAttr} class="${atomClass('icon', props, h)} atom-icon-${h.escapeHtml(asString(props.size, 'md'))}">${svg}</div>` : ''
    }
    case 'TextRow': {
      const text = asString(props.text)
      if (!text) return ''
      return `<p${idAttr} class="${atomClass('text', props, h)}">${blockIconSvg(asString(props.icon))}<span>${h.escapeHtml(text)}</span></p>`
    }
    default:
      return null
  }
}

export function extractRound2PlainText(block: ComponentData): string[] {
  const props = asRecord(block.props)
  const out: string[] = []
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.trim().length > 0) out.push(v.trim())
  }
  switch (block.type) {
    case 'Purchase':
      push(props.subtitle)
      push(props.priceSummary)
      push(props.moq)
      push(props.leadTime)
      for (const t of asArray(props.terms)) {
        const rec = asRecord(t)
        push(rec.title)
        push(rec.detail)
      }
      break
    case 'Consult':
      push(props.responseNote)
      for (const r of asArray(props.salesReps)) {
        const rec = asRecord(r)
        push(rec.name)
        push(rec.region)
        push(rec.languages)
      }
      break
    case 'Catalog':
      push(props.query)
      for (const r of asArray(props.reviews)) {
        const rec = asRecord(r)
        push(rec.quote)
        push(rec.company)
      }
      break
    case 'GlobalTrade':
      for (const r of asArray(props.regions)) push(r)
      for (const cp of asArray(props.checkpoints)) {
        const rec = asRecord(cp)
        push(rec.title)
        push(rec.detail)
      }
      for (const cert of asArray(props.certificates)) {
        const rec = asRecord(cert)
        push(rec.name)
        push(rec.number)
      }
      break
    case 'Showcase':
      push(props.quote)
      push(props.author)
      push(props.eventLocation)
      for (const a of asArray(props.awards)) {
        const rec = asRecord(a)
        push(rec.title)
        push(rec.issuer)
      }
      for (const t of asArray(props.tabs)) {
        const rec = asRecord(t)
        push(rec.heading)
      }
      break
    default:
      break
  }
  return out
}

/** 静态 CSS（绝不含 transform/translate/scale，全部走 Site Theme 变量与逻辑属性，支持 RTL 与 Mobile 390px） */
export const ROUND2_STATIC_CSS: readonly string[] = [
  // 现代排版与 390px 零横向溢出守卫（mwg: css-layout / typography / form-factor-adaptation）
  `body { text-align: start; overflow-wrap: anywhere; }`,
  `h1, h2, h3, h4 { text-wrap: balance; }`,
  `p, li { text-wrap: pretty; }`,
  `img, svg, video, iframe { max-inline-size: 100%; }`,
  `table { max-inline-size: 100%; overflow-wrap: anywhere; }`,
  `th, td { text-align: start; overflow-wrap: anywhere; word-break: break-word; }`,
  `.card, .stat-card, .hero-inner > *, .purchase-buy-grid > *, .sample-checkout-grid > *, .catalog-layout > *, .case-item > *, .page-header-inner > *, .form-field { min-inline-size: 0; }`,
  // 统一 >= 44px 可点击触控目标（WCAG 2.5.5 / mwg: form-factor-adaptation）
  `.nav-list a, .lang-switcher a { display: inline-flex; align-items: center; justify-content: center; min-block-size: 44px; min-inline-size: 44px; padding-inline: 0.5rem; }`,
  `.social-link, .share-link { display: inline-flex; align-items: center; justify-content: center; min-block-size: 44px; min-inline-size: 44px; padding-block: 0.5rem; padding-inline: 0.9rem; }`,
  `.utility-search input, .form-field select { min-block-size: 44px; }`,
  // UI/Button 127:299 按下态（颜色/透明度常开；缩放仅在 no-preference）
  `.btn:active { opacity: 0.88; box-shadow: none; }`,
  // 原生 <dialog> 与 [popover]（mwg: dialog）
  `dialog:modal { max-inline-size: min(92vw, 44rem); inline-size: 100%; border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-bg); color: var(--color-text); padding: 1.5rem; box-shadow: var(--shadow-card); overscroll-behavior: contain; }`,
  `dialog::backdrop { background: rgba(15, 23, 42, 0.48); overflow: hidden; overscroll-behavior: contain; }`,
  `.dialog-header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-block-end: 1rem; }`,
  `.site-popover { border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-bg); color: var(--color-text); padding: 1rem; box-shadow: var(--shadow-card); }`,
  // Purchase (Site/Purchase 121:1382)
  `.block-purchase { padding-block: var(--section-pad); }`,
  `.purchase-buy-box .purchase-buy-grid, .purchase-sample-checkout .sample-checkout-grid { display: grid; gap: 1.5rem; align-items: start; }`,
  `@media (min-width: 48rem) { .purchase-buy-box .purchase-buy-grid, .purchase-sample-checkout .sample-checkout-grid { grid-template-columns: 1fr 1fr; } }`,
  `.purchase-sticky-bar { position: sticky; inset-block-end: 0; inset-inline: 0; z-index: 15; background: var(--color-surface); border-block-start: 1px solid var(--color-border); padding-block: 0.75rem; }`,
  `.purchase-sticky-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; }`,
  `.purchase-quick-view .purchase-quick-body { display: grid; gap: 1rem; }`,
  `.purchase-order-tracking .order-steps { list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 140px), 1fr)); gap: 0.75rem; padding: 0; margin-block: 1rem 0; margin-inline: 0; }`,
  `.order-step { border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: 0.75rem; background: var(--color-surface); }`,
  `.order-step.is-current { border-color: var(--color-primary); }`,
  `.purchase-trade-terms .trade-terms-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 1rem; }`,
  `.purchase-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-block: 1rem; }`,
  `.purchase-safety-note { font-size: 0.85rem; color: var(--color-text-muted); }`,
  `.variant-chips, .payment-methods { display: flex; flex-wrap: wrap; gap: 0.5rem; list-style: none; padding: 0; margin-block: 0.5rem; margin-inline: 0; }`,
  `.variant-chip, .payment-badge { display: inline-flex; align-items: center; gap: 0.35rem; padding-block: 0.4rem; padding-inline: 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); font-size: 0.9rem; }`,
  // Consult (Site/Consult 122:1406)
  `.block-consult { padding-block: var(--section-pad); }`,
  `.consult-modal, .consult-book-a-call, .consult-rfq-wizard, .consult-contact-dock, .consult-callback, .consult-regional-sales, .consult-sample-request { color: var(--color-text); }`,
  `.sales-reps-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 1rem; }`,
  `.rfq-steps { list-style: none; display: flex; flex-wrap: wrap; gap: 0.75rem; padding: 0; margin-block: 0 1rem; margin-inline: 0; }`,
  `.wizard-step { padding-block: 0.35rem; padding-inline: 0.75rem; border-radius: 999px; border: 1px solid var(--color-border); background: var(--color-surface); }`,
  `.wizard-step.is-active { background: var(--color-primary); color: var(--color-on-primary); border-color: var(--color-primary); }`,
  `.contact-dock-list { list-style: none; display: flex; flex-wrap: wrap; gap: 0.75rem; padding: 0; margin: 0; }`,
  `.dock-link { display: inline-flex; align-items: center; justify-content: center; min-block-size: 44px; min-inline-size: 44px; padding-block: 0.5rem; padding-inline: 1rem; border-radius: 999px; border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); text-decoration: none; }`,
  // Catalog (Site/Catalog 123:1484)
  `.block-catalog { padding-block: var(--section-pad); }`,
  `.catalog-filter-sidebar .catalog-layout { display: grid; gap: 1.5rem; }`,
  `@media (min-width: 48rem) { .catalog-filter-sidebar .catalog-layout { grid-template-columns: 16rem 1fr; align-items: start; } }`,
  `.catalog-filter-group { border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: 0.75rem; margin-block-end: 0.75rem; }`,
  `.filter-option { display: flex; align-items: center; gap: 0.5rem; padding-block: 0.25rem; }`,
  `.catalog-list-view .catalog-list { display: grid; gap: 1rem; }`,
  // a lone product keeps its column instead of stretching its photo over the page
  `.block-catalog .card-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr)); }`,
  `.catalog-list-item .card-img { inline-size: min(100%, 16rem); }`,
  `.catalog-pagination .pagination-list { list-style: none; display: flex; flex-wrap: wrap; gap: 0.5rem; padding: 0; margin: 0; }`,
  `.page-link { display: inline-flex; min-inline-size: 44px; min-block-size: 44px; padding-inline: 0.5rem; align-items: center; justify-content: center; border: 1px solid var(--color-border); border-radius: var(--radius-sm); text-decoration: none; color: var(--color-text); }`,
  `.page-link.is-current { background: var(--color-primary); color: var(--color-on-primary); border-color: var(--color-primary); }`,
  `.catalog-no-results .catalog-empty { text-align: center; padding-block: 1.5rem; }`,
  `.catalog-buyer-reviews .reviews-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 1rem; }`,
  `.catalog-compare-tray .compare-tray-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; padding: 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }`,
  // GlobalTrade (Site/Global Trade 124:1439)
  `.block-global-trade { padding-block: var(--section-pad); }`,
  `.global-trade-export-map .region-list { list-style: none; display: flex; flex-wrap: wrap; gap: 0.5rem; padding: 0; margin-block: 1rem 0; margin-inline: 0; }`,
  `.region-tag { padding-block: 0.35rem; padding-inline: 0.75rem; border-radius: 999px; border: 1px solid var(--color-border); background: var(--color-surface); font-size: 0.9rem; }`,
  `.global-trade-distributor-program .distributor-form { max-inline-size: 32rem; }`,
  `.global-trade-oem-configurator .oem-config-grid { display: grid; gap: 1.5rem; }`,
  `.global-trade-quality-control .trade-checkpoints, .global-trade-packaging-shipping .trade-checkpoints, .global-trade-warranty-support .trade-checkpoints { list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 1rem; padding: 0; margin-block: 1rem; margin-inline: 0; }`,
  `.global-trade-factory-tour .video-placeholder { position: relative; border-radius: var(--radius-lg); overflow: hidden; border: 1px solid var(--color-border); background: var(--color-surface); }`,
  `.global-trade-certificate-verify .cert-verify-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 1rem; }`,
  // OverlayPanel (Site/Overlays 125:1264)
  `.block-overlay-panel { padding-block: 1.5rem; }`,
  `.overlay-panel-mobile-menu, .overlay-panel-search, .overlay-panel-lightbox, .overlay-panel-video-modal, .overlay-panel-subscribe-popup, .overlay-panel-language-currency, .overlay-panel-toasts { color: var(--color-text); }`,
  `.toast-stack { display: grid; gap: 0.75rem; max-inline-size: 28rem; }`,
  `.toast-item { padding-block: 0.85rem; padding-inline: 1rem; border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); }`,
  `.toast-error { border-color: var(--color-danger); }`,
  // Showcase (Site/Showcase 126:1214)
  `.block-showcase { padding-block: var(--section-pad); }`,
  `.showcase-logo-marquee .marquee-viewport { overflow-x: auto; }`,
  `.showcase-logo-marquee .marquee-track { list-style: none; display: flex; flex-wrap: wrap; gap: 1.25rem; padding: 0; margin: 0; }`,
  `.showcase-logo-marquee .marquee-item { padding-block: 0.65rem; padding-inline: 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); font-weight: 600; }`,
  `.showcase-before-after .before-after-stage { display: grid; gap: 1rem; }`,
  `@media (min-width: 48rem) { .showcase-before-after .before-after-stage { grid-template-columns: 1fr 1fr; } .ba-slider-wrap { grid-column: 1 / -1; } }`,
  `.showcase-event-countdown .countdown-units { display: flex; flex-wrap: wrap; gap: 1rem; margin-block: 1rem; margin-inline: 0; }`,
  `.showcase-event-countdown .countdown-units > div { min-inline-size: 4.5rem; padding: 0.75rem; border-radius: var(--radius-md); border: 1px solid var(--color-border); background: var(--color-surface); text-align: center; }`,
  `.showcase-press-awards .awards-list { list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 1rem; padding: 0; margin: 0; }`,
  `.showcase-tabs .tabs-list, .block-tabs .tabs-list { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-block-end: 1rem; border-block-end: 1px solid var(--color-border); padding-block-end: 0.5rem; }`,
  `.tab-btn { display: inline-flex; align-items: center; justify-content: center; min-block-size: 44px; min-inline-size: 44px; padding-block: 0.5rem; padding-inline: 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); cursor: pointer; }`,
  `.tab-btn[aria-selected="true"] { background: var(--color-primary); color: var(--color-on-primary); border-color: var(--color-primary); }`,
  `.showcase-video-testimonial .video-testimonial-grid { display: grid; gap: 1.5rem; align-items: center; }`,
  // header block
  `.block-header { padding-block: 1rem; }`,
  `.block-header:not(.header-transparent) { background: var(--color-surface); border-block-end: 1px solid var(--color-border); }`,
  `.header-with-search .utility-search { flex: 1 1 16rem; margin-top: 0; align-items: center; }`,
  `.header-with-search .utility-search label { flex-basis: auto; }`,
  `.mega-menu { flex: 1 0 100%; padding-block-start: 1rem; border-block-start: 1px solid var(--color-border); }`,
  `.mega-menu ul { list-style: none; margin: 0; padding: 0; }`,
  `.mega-menu > ul { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: 1rem 1.5rem; }`,
  `.mega-menu a, .mega-menu strong { display: flex; align-items: center; min-block-size: 44px; color: inherit; font-weight: 600; text-decoration: none; }`,
  `.mega-menu li li a { color: var(--color-text-muted); font-weight: 400; }`,
  // category grid: tiles is the plain card, which the other three depart from; sidebar is always one column
  `.product-grid-large .card-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr)); gap: 1.5rem; }`,
  `.product-grid-large .card { padding: 1.5rem; }`,
  `.product-grid-large .card h3 { font-size: 1.5rem; }`,
  `.product-grid-large .card-img { inline-size: 100%; aspect-ratio: 16 / 9; object-fit: cover; margin-block-end: 1rem; border-radius: var(--radius-sm); }`,
  `:is(.product-grid-icon-list, .product-grid-sidebar) .card { box-shadow: none; padding: 0.75rem; }`,
  `:is(.product-grid-icon-list, .product-grid-sidebar) .card :is(h3, p) { margin: 0; font-size: 1rem; }`,
  `:is(.product-grid-icon-list, .product-grid-sidebar) .card:has(> .card-img) { display: grid; grid-template-columns: 3.5rem minmax(0, 1fr); column-gap: 1rem; align-items: center; }`,
  `:is(.product-grid-icon-list, .product-grid-sidebar) .card-img { grid-row: 1 / span 2; inline-size: 3.5rem; aspect-ratio: 1; object-fit: cover; border-radius: var(--radius-sm); }`,
  `.product-grid-sidebar .card-grid { grid-template-columns: minmax(0, 1fr); gap: 0; max-inline-size: 20rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); overflow: hidden; }`,
  `.product-grid-sidebar .card { border: 0; border-radius: 0; }`,
  `.product-grid-sidebar .card + .card { border-block-start: 1px solid var(--color-border); }`,
  `.block-accordion details, .block-faq details { border: 1px solid var(--color-border); border-radius: var(--radius-md); padding-block: 0.65rem; padding-inline: 1rem; margin-block-end: 0.65rem; background: var(--color-surface); }`,
  `.block-accordion summary, .block-faq summary { display: flex; align-items: center; min-block-size: 44px; font-weight: 600; cursor: pointer; }`,
  // Heading / Button / Icon / TextRow: inside a section or column that already has its side padding they add none
  `.block-atom { margin-block-end: 0.75rem; }`,
  `:is(.block-section, .block-columns, .block-grid) .block-atom { padding-inline: 0; }`,
  `.atom-center { text-align: center; }`,
  `.atom-end { text-align: end; }`,
  `.atom-icon svg { inline-size: 2rem; block-size: 2rem; }`,
  `.atom-icon-sm svg { inline-size: 1.25rem; block-size: 1.25rem; }`,
  `.atom-icon-lg svg { inline-size: 3rem; block-size: 3rem; }`,
  `.atom-text { display: flex; align-items: flex-start; gap: 0.5rem; }`,
  `.atom-text svg { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin-block-start: 0.2em; }`,
  `.atom-text.atom-center { justify-content: center; }`,
  `.atom-text.atom-end { justify-content: flex-end; }`,
  // Site/Mobile (129:1273, 390px 移动断点，>= 48px 触控目标 per mwg: forms + 单列折叠防溢出)
  `@media (max-width: 47.99rem) { .container { padding-inline: 0.875rem; } .site-header .header-inner { gap: 0.65rem; } .btn, .form-field input, .form-field textarea, .page-link { min-block-size: 48px; } .page-link { min-inline-size: 48px; } .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .product-grid-side-by-side .card-grid, .product-grid-side-by-side .card, .subscribe-inline form { grid-template-columns: minmax(0, 1fr); } .subscribe-inline form > button[type="submit"] { grid-column: 1; grid-row: auto; } .purchase-sticky-bar { inset-inline: 0; padding-block: 0.65rem; } .purchase-actions .btn { flex: 1 1 100%; text-align: center; } .contact-dock-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); } }`,
]

/** 仅放入 @media (prefers-reduced-motion: no-preference) 内的位移/缩放动效规则 */
export const ROUND2_MOTION_CSS: readonly string[] = [
  `@keyframes marquee-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }`,
  `@keyframes marquee-scroll-rtl { from { transform: translateX(0); } to { transform: translateX(50%); } }`,
  `.showcase-logo-marquee .marquee-track { flex-wrap: nowrap; width: max-content; animation: marquee-scroll 30s linear infinite; }`,
  `[dir="rtl"] .showcase-logo-marquee .marquee-track { animation-name: marquee-scroll-rtl; }`,
  `.showcase-logo-marquee .marquee-viewport:hover .marquee-track, .showcase-logo-marquee .marquee-viewport:focus-within .marquee-track, .showcase-logo-marquee [data-marquee-paused="true"] .marquee-track { animation-play-state: paused; }`,
  `dialog:modal[open] { animation: reveal-up var(--motion-overlay) var(--motion-ease) both; }`,
]
