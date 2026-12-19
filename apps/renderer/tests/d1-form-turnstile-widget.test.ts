import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import { auditCompiledReleasePerformance } from '../src/perf-audit.ts'

describe('D1-FORM-TURNSTILE-WIDGET · 买家询盘表单 Turnstile 挂载与错误文案本地化', () => {
  const renderer = createStaticSiteRenderer()

  it('未传 turnstileSiteKey 时保持向后兼容，不渲染 Turnstile 容器且性能预算全绿', () => {
    const input = buildDemoCompileInput()
    const artifact = renderer.compileStaticSiteRelease(input)

    const contactHtml = artifact.files['contact/index.html']?.content ?? ''
    expect(contactHtml).toContain('data-inquiry-form="true"')
    expect(contactHtml).not.toContain('data-turnstile-container="true"')

    const audit = auditCompiledReleasePerformance(artifact, 'contact/index.html')
    expect(audit.thirdPartyScriptCount).toBe(0)
    expect(audit.withinBudget).toBe(true)
  })

  it('传入 turnstileSiteKey 时在联系表单渲染 Turnstile 容器、按需懒加载脚本且不违背首屏零第三方脚本预算', () => {
    const siteKey = '0x4AAAAAAATestTurnstileKey001'
    const input = buildDemoCompileInput()
    const artifact = renderer.compileStaticSiteRelease({
      ...input,
      turnstileSiteKey: siteKey,
    })

    const contactHtml = artifact.files['contact/index.html']?.content ?? ''
    expect(contactHtml).toContain('class="cf-turnstile"')
    expect(contactHtml).toContain(`data-sitekey="${siteKey}"`)
    expect(contactHtml).toContain('data-turnstile-container="true"')
    // 静态 HTML 中不直接插入第三方 <script src="https://...">，由交互脚本按需加载
    expect(contactHtml).not.toMatch(/<script[^>]+challenges\.cloudflare\.com/i)

    const audit = auditCompiledReleasePerformance(artifact, 'contact/index.html')
    expect(audit.thirdPartyScriptCount).toBe(0)
    expect(audit.withinBudget).toBe(true)

    const jsPath = artifact.hashedInteractiveJsPath
    expect(jsPath).toBeTruthy()
    const js = jsPath ? (artifact.files[jsPath]?.content ?? '') : ''
    expect(js).toContain('challenges.cloudflare.com/turnstile/v0/api.js')
    expect(js).toContain('cf-turnstile-response')
    // 具备 en / zh-CN / zh-TW 三语错误提示，不再回落裸 "Error"
    expect(js).toContain('请先完成人机验证')
    expect(js).toContain('請先完成人機驗證')
    expect(js).toContain('Please complete the human verification')
    expect(js).not.toContain(': "Error"')
  })
})
