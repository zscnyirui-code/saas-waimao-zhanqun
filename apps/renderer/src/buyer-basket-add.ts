// "Add to Basket", shared by the template catalog page and merchant sites, and the basket page's answer to
// /inquiry-basket?add=SKU for a browser without JavaScript.

export interface BasketCatalogEntry {
  readonly sku: string
  readonly name: string
  /** 0: no confirmed minimum order, so none is shown */
  readonly moq: number
}

export interface BasketItemView extends BasketCatalogEntry {
  readonly specSummary: string
  readonly quantity: number
  readonly unitLabel?: string
}

const ITEMS_START = '<!--basket-items-->'
const ITEMS_END = '<!--/basket-items-->'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/(\bon[a-z]+)\s*=/gi, '$1&#61;')
}

/** A plain link, so it works without JavaScript. basketHref is the basket page in the page's language. */
export function basketAddLinkHtml(sku: string, label: string, className: string, basketHref = '/inquiry-basket'): string {
  return `<a class="${className}" href="${escapeHtml(basketHref)}?add=${encodeURIComponent(sku)}">${escapeHtml(label)}</a>`
}

export function basketItemHtml(item: BasketItemView, index: number, qtyLabel: string): string {
  const moq = Math.max(0, Math.trunc(item.moq))
  const hint = [item.specSummary ? escapeHtml(item.specSummary) : '', moq ? `MOQ ${moq}` : ''].filter(Boolean).join(' · ')
  return `<article class="bt-card bt-card-elevated" data-basket-item="${escapeHtml(item.sku)}" style="margin-block-end:0.75rem">
                <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;align-items:center">
                  <div>
                    <span class="bt-badge bt-mono">${escapeHtml(item.sku)}</span>
                    <h3 style="margin-block:0.35rem 0.2rem">${escapeHtml(item.name)}</h3>
                    <p class="bt-field-hint">${hint}</p>
                  </div>
                  <div class="bt-field" style="margin-block-end:0;inline-size:min(100%, 8.5rem)">
                    <label for="qty-${index}">${escapeHtml(qtyLabel)} (${escapeHtml(item.unitLabel ?? 'pcs')})</label>
                    <input id="qty-${index}" name="items[${index}][quantity]" type="number" min="${moq || 1}" value="${Math.max(1, Math.trunc(item.quantity))}" data-qty-input>
                  </div>
                </div>
              </article>`
}

export function basketItemsSlot(itemsHtml: string): string {
  return `${ITEMS_START}${itemsHtml}${ITEMS_END}`
}

/** The products this site offers, carried by the basket page: nothing else can be added by address. */
export function basketCatalogHtml(entries: readonly BasketCatalogEntry[], qtyLabel: string): string {
  const rows = entries
    .map(
      (e) =>
        `<li data-basket-product="${escapeHtml(e.sku.toLowerCase())}" data-sku="${escapeHtml(e.sku)}" data-name="${escapeHtml(e.name)}" data-moq="${Math.max(0, Math.trunc(e.moq))}"></li>`,
    )
    .join('')
  return `<ul hidden data-basket-catalog data-qty-label="${escapeHtml(qtyLabel)}">${rows}</ul>`
}

const unescapeHtml = (value: string): string =>
  value
    .replace(/&#61;/g, '=')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')

/** The published basket page with the asked-for product in it; unchanged when the site does not offer that SKU. */
export function applyBasketAdd(html: string, sku: string): string {
  const key = sku.trim().toLowerCase()
  const start = html.indexOf(ITEMS_START)
  const end = html.indexOf(ITEMS_END)
  if (!key || key.length > 120 || start < 0 || end < start) return html
  const row = new RegExp(/<li data-basket-product="([^"]*)" data-sku="([^"]*)" data-name="([^"]*)" data-moq="(\d+)"><\/li>/g)
  const found = [...html.matchAll(row)].find((m) => m[1] === escapeHtml(key))
  if (!found) return html
  const qtyLabel = unescapeHtml(/data-basket-catalog data-qty-label="([^"]*)"/.exec(html)?.[1] ?? '')
  const moq = Number(found[4])
  const item = basketItemHtml({ sku: unescapeHtml(found[2] ?? ''), name: unescapeHtml(found[3] ?? ''), specSummary: '', moq, quantity: moq }, 0, qtyLabel)
  const filled = `${html.slice(0, start)}${basketItemsSlot(item)}${html.slice(end + ITEMS_END.length)}`
  return filled.replace(/(data-basket-submit-btn>[^<]*)\(0\)<\/button>/, '$1(1)</button>')
}
