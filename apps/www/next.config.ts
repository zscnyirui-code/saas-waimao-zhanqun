import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'
import { DEMO_SITE_CSP } from './src/lib/demo-csp'
import { DEMO_SLUG_PATTERN } from './src/lib/demo-slugs'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
// The invite-code page shows the Cloudflare Turnstile widget: that page alone may load it
const TURNSTILE = 'https://challenges.cloudflare.com'
const INVITE_CSP = CSP.replace("script-src 'self'", `script-src 'self' ${TURNSTILE}`)
  .replace("connect-src 'self'", `connect-src 'self' ${TURNSTILE}`)
  .replace("frame-src 'none'", `frame-src ${TURNSTILE}`)
// The page of a demo frames that demo, which is this site's own
const DEMO_PAGE_CSP = CSP.replace("frame-src 'none'", "frame-src 'self'")

const config: NextConfig = {
  // 工作区里的包直接导出 TypeScript 源码，由这里转译
  transpilePackages: [
    '@platform/access-gate',
    '@platform/core',
    '@platform/guards',
    '@platform/i18n',
    '@platform/migration-auditor',
    '@platform/renderer',
    '@platform/site-engine',
    '@platform/sitespec',
  ],
  // 见 src/proxy.ts：代理层保留原始请求地址，404 内部重写才不会被当成外部跳转
  skipProxyUrlNormalize: true,
  // 部署时建到 .next.build（infra/deploy/deploy.sh），运行中的旧版仍读 .next
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  reactStrictMode: true,
  images: { unoptimized: true },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: CSP },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      // Listed after the catch-all: the later header of the same name wins
      { source: '/join/invite-wire', headers: [{ key: 'Content-Security-Policy', value: INVITE_CSP }] },
      // The twenty demos: only their page may frame, only their compiled site may be framed, and by this site alone
      { source: `/templates/:demo(${DEMO_SLUG_PATTERN})`, headers: [{ key: 'Content-Security-Policy', value: DEMO_PAGE_CSP }] },
      {
        source: `/templates/:demo(${DEMO_SLUG_PATTERN})/site/:path*`,
        headers: [
          { key: 'Content-Security-Policy', value: DEMO_SITE_CSP },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ]
  },
}

export default withNextIntl(config)
