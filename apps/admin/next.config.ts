import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'
import { PREVIEW_SANDBOX } from './src/lib/preview-sandbox.ts'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"

// The one page that hands the buyer to Airwallex's hosted checkout loads their SDK; nowhere else may
const AIRWALLEX_SCRIPTS =
  'https://static.airwallex.com https://static.sandbox.airwallex.com https://checkout.airwallex.com https://checkout.sandbox.airwallex.com'
const PAY_CSP = CSP.replace("script-src 'self' 'unsafe-inline'", `script-src 'self' 'unsafe-inline' ${AIRWALLEX_SCRIPTS}`).replace(
  "connect-src 'self'",
  `connect-src 'self' ${AIRWALLEX_SCRIPTS}`,
)

const config: NextConfig = {
  // 工作区里的包直接导出 TypeScript 源码，由这里转译
  transpilePackages: [
    '@platform/access-gate',
    '@platform/adapters',
    '@platform/core',
    '@platform/crm-inquiries',
    '@platform/db',
    '@platform/db-repositories',
    '@platform/i18n',
    '@platform/migration-auditor',
    '@platform/sitespec',
    '@platform/renderer',
    '@platform/guards',
    '@platform/site-engine',
    '@platform/industry-packs',
  ],
  // 数据库驱动只在服务端用，不打进包里
  serverExternalPackages: ['tesseract.js', 'fontkit', 'pg', '@electric-sql/pglite', '@electric-sql/pglite-pgvector'],
  // 部署时建到 .next.build（infra/deploy/deploy.sh），运行中的旧版仍读 .next
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  // proxy 默认只缓冲请求体的前 10 MB，超出部分会被截掉；素材直传上限是 20 MB
  experimental: { proxyClientMaxBodySize: '21mb' },
  reactStrictMode: true,
  // 后台不用 Next 自带的图片优化（素材经素材服务与 CDN 处理），运行时也就不加载 sharp/libvips（许可豁免见 tools/accept/license-waivers.json）
  images: { unoptimized: true },
  // 图片描述：/alt/[locale] 的路由只出 GET，直传弹窗带标记的 PUT 转给素材本身的路由
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/api/merchant/assets/:assetId/alt/:locale',
          has: [{ type: 'header', key: 'x-asset-alt-save' }],
          destination: '/api/merchant/assets/:assetId',
        },
      ],
    }
  },
  // 后台不给别的站点嵌进框架里，也不让浏览器猜内容类型
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: CSP },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // microphone=(self)：编辑器的“按住说话”（C4-10）用浏览器语音识别
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
        ],
      },
      { source: '/wallet/topup/pay/:path*', headers: [{ key: 'Content-Security-Policy', value: PAY_CSP }] },
      // #124 the public preview shows merchant content on this origin: an opaque sandbox keeps its scripts away from the
      // console and its forms inert. Later entries override the same header above.
      {
        source: '/api/preview/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: `${PREVIEW_SANDBOX}; ${CSP}` },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ]
  },
}

export default withNextIntl(config)
