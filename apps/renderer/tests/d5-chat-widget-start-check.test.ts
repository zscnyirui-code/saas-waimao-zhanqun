// @vitest-environment happy-dom
// D5: the first chat message carries the bot-check token; the visitor's chat key never goes into the inquiry's key.
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { getBuyerChatWidgetAssets, renderBuyerChatWidgetHtml } from '../src/buyer-chat-widget.ts'

it('asks for the check before the first message and keeps the chat key out of the idempotency key', async () => {
  const sent: { url: string; body: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) })
    return Response.json({ mode: 'LEAD_CAPTURE_PROMPT', replyText: 'ok', stored: true, leadHandoffToken: 't', messages: [] })
  })
  document.body.innerHTML = renderBuyerChatWidgetHtml({ locale: 'en', turnstileSiteKey: 'site-key' })
  runInNewContext(getBuyerChatWidgetAssets().jsContent, { document, window, fetch, HTMLButtonElement, HTMLDialogElement, Uint32Array, console })
  const $ = <T extends Element>(q: string) => document.querySelector(q) as unknown as T
  const input = $<HTMLInputElement>('[data-chat-input]')
  const send = () => $<HTMLFormElement>('[data-chat-form]').dispatchEvent(new Event('submit', { cancelable: true }) as never)
  const chats = () => sent.filter((s) => s.url === '/_api/chat' && s.body.visitorMessage)

  input.value = 'price?'
  send()
  expect(chats()).toEqual([])
  expect(input.value).toBe('price?')

  $<HTMLElement>('[data-chat-start-check]').innerHTML = '<input type="hidden" name="cf-turnstile-response" value="cf-1">'
  send()
  await vi.waitFor(() => expect($<HTMLElement>('[data-chat-lead-section]').hidden).toBe(false))
  expect(chats()[0]?.body['cf-turnstile-response']).toBe('cf-1')
  await vi.waitFor(() => expect($<HTMLElement>('[data-chat-start-check]').hidden).toBe(true))
  input.value = 'and lead time?'
  send()
  expect(chats()).toHaveLength(2)

  const lead = $<HTMLFormElement>('[data-chat-lead-form]')
  const set = (name: string, value: string) => {
    ;(lead.querySelector(`[name="${name}"]`) as unknown as HTMLInputElement).value = value
  }
  set('buyerName', 'Lena')
  set('buyerEmail', 'lena@buyer.example')
  set('message', '500 pcs')
  ;(lead.querySelector('[name="consent"]') as unknown as HTMLInputElement).checked = true
  ;(lead.querySelector('[data-turnstile-container]') as unknown as HTMLElement).innerHTML = '<input type="hidden" name="cf-turnstile-response" value="cf-2">'
  lead.dispatchEvent(new Event('submit', { cancelable: true }) as never)
  const inquiry = sent.find((s) => s.url.endsWith('/_api/inquiry'))?.body
  expect(String(inquiry?.idempotencyKey)).toMatch(/^[A-Za-z0-9_.:-]{16,128}$/)
  expect(String(inquiry?.idempotencyKey)).not.toContain(String(inquiry?.sessionId))
  vi.unstubAllGlobals()
})
