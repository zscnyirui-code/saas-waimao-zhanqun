import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
// The invite-code page shows the Cloudflare Turnstile widget: that page alone may load it
const TURNSTILE = 'https://challenges.cloudflare.com'
const INVITE_CSP = CSP.replace("script-src 'self'", `script-src 'self' ${TURNSTILE}`)
  .replace("connect-src 'self'", `connect-src 'self' ${TURNSTILE}`)
  .replace("frame-src 'none'", `frame-src ${TURNSTILE}`)

const config: NextConfig = {
  // 工作区里的包直接导出 TypeScript 源码，由这里转译
  transpilePackages: ['@platform/access-gate', '@platform/core', '@platform/i18n', '@platform/migration-auditor'],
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
    ]
  },
}

export default withNextIntl(config)
