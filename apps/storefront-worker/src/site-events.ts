// G1-01 页面浏览以外的站点事件：从已上线页面与请求里认出事件，以及装进页面的那段点击脚本。
// 不写 Cookie、不读个人数据；买家在同意条上拒绝统计时一律不记。

import { SITE_LOCALES } from '@platform/core'

export const SITE_EVENTS_PATH = '/_api/events'
export const SITE_EVENTS_SCRIPT_PATH = '/_api/events.js'
const SCRIPT_TAG = `<script src="${SITE_EVENTS_SCRIPT_PATH}" defer></script>`

export const SITE_EVENTS_SCRIPT = `(function(){
var send=function(type){navigator.sendBeacon('${SITE_EVENTS_PATH}',JSON.stringify({type:type,path:location.pathname}))};
document.addEventListener('click',function(e){
var a=e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.getAttribute('href')||'';
if(/^mailto:/i.test(h))send('EMAIL_CLICK');
else if(/^tel:/i.test(h))send('PHONE_CLICK');
else if(/^https:\\/\\/(wa\\.me|api\\.whatsapp\\.com)\\//i.test(h))send('WHATSAPP_CLICK')},true);
var started=new WeakSet();
document.addEventListener('input',function(e){
var f=e.target.form;if(!f||started.has(f)||!f.matches('form[action="/_api/inquiry"],form[data-buyer-basket-form]'))return;
started.add(f);send('FORM_START')},true);
})();
`

// 文件下载（FILE_DOWNLOAD）要带文件编号，下载链接里现在没有这个编号，所以不在这里记。
const CLIENT_EVENT_TYPES = ['FORM_START', 'WHATSAPP_CLICK', 'EMAIL_CLICK', 'PHONE_CLICK'] as const
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PATH_RE = /^\/[^?#\s]{0,1023}$/

export function withEventsScript(html: string): string {
  const at = html.lastIndexOf('</body>')
  return at < 0 ? html : `${html.slice(0, at)}${SCRIPT_TAG}\n${html.slice(at)}`
}

/** 同意条写的一方 Cookie（名字与结构见 renderer 的 buyer-cookie-consent-panel）里统计项为关。 */
export function analyticsRejected(cookieHeader: string | null): boolean {
  const raw = /(?:^|;)\s*sp_buyer_consent=([^;]*)/.exec(cookieHeader ?? '')?.[1]
  if (!raw) return false
  try {
    return JSON.parse(decodeURIComponent(raw))?.a === 0
  } catch {
    return false
  }
}

/** 点击脚本发来的事件；类型或路径不合格时返回 null。 */
export function parseClientEvent(raw: string): { eventType: (typeof CLIENT_EVENT_TYPES)[number]; pagePath: string } | null {
  let body: { type?: unknown; path?: unknown }
  try {
    body = JSON.parse(raw) ?? {}
  } catch {
    return null
  }
  const eventType = CLIENT_EVENT_TYPES.find((t) => t === body.type)
  return eventType && typeof body.path === 'string' && PATH_RE.test(body.path) ? { eventType, pagePath: body.path } : null
}

const localePrefix = (path: string): string => SITE_LOCALES.find((l) => l === path.split('/')[1]) ?? ''

/** 一次页面响应里可认出的事件：产品详情页的浏览，以及从本站另一种语言的页面过来的语言切换。 */
export function pageEvents(input: { html: string; pathname: string; host: string; referrer: string | null }): {
  locale: string | null
  productId: string | null
  localeSwitched: boolean
} {
  const locale = /<html[^>]*\blang="([^"]+)"/i.exec(input.html)?.[1] ?? null
  const isProductPage = /(^|\/)products\/[^/]+\/?$/.test(input.pathname)
  const pageId = isProductPage ? /<meta name="platform-page-id" content="([^"]+)">/.exec(input.html)?.[1] : undefined
  let localeSwitched = false
  try {
    const from = input.referrer ? new URL(input.referrer) : null
    localeSwitched = from !== null && from.host === input.host && localePrefix(from.pathname) !== localePrefix(input.pathname)
  } catch {
    localeSwitched = false
  }
  return { locale, productId: pageId && UUID_RE.test(pageId) ? pageId : null, localeSwitched }
}

/** 蜜罐命中的提交对外应答与收下的一样，所以要看请求本身：填了蜜罐字段的不算一次表单提交。读不出时按命中处理。 */
export async function hitHoneypot(request: Request): Promise<boolean> {
  try {
    if (request.headers.get('content-type')?.includes('application/json')) {
      const body = (await request.json()) as { honeypot?: unknown; honeypotValue?: unknown }
      return Boolean(body.honeypot || body.honeypotValue)
    }
    const form = await request.formData()
    return Boolean(form.get('honeypot') || form.get('honeypotValue'))
  } catch {
    return true
  }
}
