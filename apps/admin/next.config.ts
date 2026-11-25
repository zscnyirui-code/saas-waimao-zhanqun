import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

const config: NextConfig = {
  // 工作区里的包直接导出 TypeScript 源码，由这里转译
  transpilePackages: ['@platform/core', '@platform/db', '@platform/i18n', '@platform/sitespec'],
  // 数据库驱动只在服务端用，不打进包里
  serverExternalPackages: ['pg', '@electric-sql/pglite', '@electric-sql/pglite-pgvector'],
  poweredByHeader: false,
  reactStrictMode: true,
  // 后台不给别的站点嵌进框架里，也不让浏览器猜内容类型
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ]
  },
}

export default withNextIntl(config)
