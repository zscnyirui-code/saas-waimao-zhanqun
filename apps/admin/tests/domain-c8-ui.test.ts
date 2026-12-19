import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { normalizeCandidateHostname, validateCustomDomainHostname } from '../src/app/site/domains/domain-rules'

const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('DOMAIN-C8-UI · D07/F03-C8 域名绑定、TXT/CAA 校验、健康事件与解绑二次确认', () => {
  it('domain-rules 不声明 use client，正确规范化并校验自定义域名，拒绝 IP/localhost/保留后缀', () => {
    const rulesSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/site/domains/domain-rules.ts'), 'utf8').trimStart()
    expect(rulesSrc.startsWith("'use client'") || rulesSrc.startsWith('"use client"')).toBe(false)

    expect(normalizeCandidateHostname('  HTTPS://WWW.Apex-Lighting.COM/path?a=1  ')).toBe('www.apex-lighting.com')
    expect(normalizeCandidateHostname('trade.example.com.')).toBe('trade.example.com')

    const valid = validateCustomDomainHostname('https://www.apex-lighting.com/')
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.hostname).toBe('www.apex-lighting.com')
      expect(valid.txtRecordName).toBe('_platform-verify.www.apex-lighting.com')
      expect(valid.txtRecordValue).toMatch(/^platform-domain-verify=[a-f0-9]{16}$/)
      expect(valid.cnameTarget).toBe('edge.trade-platform.example')
    }

    for (const bad of ['', 'localhost', '127.0.0.1', '192.168.1.10', 'singlelabel', 'bad_host.com', 'site.local', 'demo.pages.dev', 'a..b.com']) {
      const res = validateCustomDomainHostname(bad)
      expect(res.ok, `${bad} 应被拒绝`).toBe(false)
    }
  })

  it('SiteDomainsWorkbench 覆盖身份核验、TXT/CAA 检查、原生 <dialog> 解绑确认与诚实待接入提示', () => {
    const wbSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/site/domains/domains-workbench.tsx'), 'utf8')
    const pageSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/site/domains/page.tsx'), 'utf8')

    expect(pageSrc).toContain('SiteDomainsWorkbench')
    expect(wbSrc).toContain('<dialog')
    expect(wbSrc).toContain('CAA')
    expect(wbSrc).toContain('TXT')
    expect(wbSrc).toContain('min-h-11')
    expect(wbSrc).toContain('pending_txt')
    // 诚实告知外部 DNS/Cloudflare 实测通道待接入，不伪造已签发证书
    expect(wbSrc).toContain('Cloudflare')
    expect(wbSrc).toMatch(/aria-live|role="alert"|role="status"/)
  })
})
