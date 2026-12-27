// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// 阿拉伯语页面上，询盘表单提交后的状态文字是阿拉伯语（此前回落到英文 "Reference: …"）。真实编译脚本、隔离 DOM。
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

async function submitArabic(turnstileSiteKey?: string) {
  const input = { ...buildDemoCompileInput(), ...(turnstileSiteKey ? { turnstileSiteKey } : {}) }
  const artifact = createStaticSiteRenderer().compileStaticSiteRelease(input)
  const doc = new DOMParser().parseFromString(artifact.files['contact/index.html']?.content ?? '', 'text/html')
  doc.documentElement.setAttribute('lang', 'ar')
  const script = artifact.files[artifact.hashedInteractiveJsPath ?? '']?.content ?? ''
  const win = {
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    location: { pathname: '/contact', search: '' },
    fetch: async () => new Response(JSON.stringify({ accepted: true, receiptRef: 'INQ-0123456789ABCDEF' }), { status: 202 }),
    document: doc,
    FormData: globalThis.FormData,
    URLSearchParams: globalThis.URLSearchParams,
    crypto: globalThis.crypto,
  }
  runInNewContext(script, { ...win, window: win }, { timeout: 1000 })
  const form = doc.querySelector<HTMLFormElement>('form[data-inquiry-form]')
  if (!form) throw new Error('no form')
  for (const field of form.querySelectorAll<HTMLInputElement>('input[required], textarea[required]')) {
    if (field.type === 'checkbox') field.checked = true
    else field.value = field.type === 'email' ? 'buyer@example.test' : 'x'
  }
  if (turnstileSiteKey) {
    const token = doc.createElement('input')
    token.name = 'cf-turnstile-response'
    token.value = 'token'
    form.append(token)
  }
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 30))
  return form.querySelector('.form-status')?.textContent ?? ''
}

describe('Arabic inquiry form status', () => {
  it.each([undefined, '1x00000000000000000000AA'])('shows the receipt line in Arabic (bot check key: %s)', async (key) => {
    const text = await submitArabic(key)
    expect(text).toContain('المرجع: INQ-0123456789ABCDEF')
    expect(text).not.toMatch(/Reference|accepted/i)
  })
})
