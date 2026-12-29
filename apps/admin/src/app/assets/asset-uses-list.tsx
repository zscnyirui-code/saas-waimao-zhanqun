// Where a file is still used, with the screen to change it on.
import Link from 'next/link'
import type { AssetUse, AssetUseKind } from '@/server/asset-uses'

const NAMES: Readonly<Record<AssetUseKind, readonly [en: string, zh: string]>> = {
  product: ['Product', '产品'],
  theme: ['Site theme', '网站外观'],
  brand: ['Brand', '品牌'],
  certificate: ['Certificate', '证书'],
  payment_code: ['Payment QR code', '收款二维码'],
  page_draft: ['Page draft', '页面草稿'],
  published_version: ['Published version you can restore', '可恢复的已发布版本'],
  quote: ['Quote', '报价单'],
  social_post: ['Social post', '社媒帖子'],
  article: ['Article', '文章'],
  campaign: ['Campaign', '营销活动'],
  mail: ['Email reply', '邮件回复'],
  outreach: ['Outreach sequence', '开发信序列'],
  company_profile: ['Company profile', '企业档案'],
  video: ['Video being made', '制作中的视频'],
  evidence: ['Evidence for a fact', '事实的证据'],
}

export function AssetUsesList({ uses, locale }: { uses: readonly AssetUse[]; locale: string }) {
  const en = locale === 'en'
  return (
    <ul data-asset-uses="" className="space-y-1 text-sm [overflow-wrap:anywhere]">
      {uses.map((use) => (
        <li key={`${use.kind}${use.label}${use.href}`}>
          {use.href ? (
            <Link href={use.href} className="inline-flex min-h-11 items-center font-medium text-brand underline">
              {NAMES[use.kind][en ? 0 : 1]}
              {use.label ? (en ? `: ${use.label}` : `：${use.label}`) : ''}
            </Link>
          ) : (
            // a use this role may not open: the kind only
            <span className="inline-flex min-h-11 items-center font-medium">{NAMES[use.kind][en ? 0 : 1]}</span>
          )}
        </li>
      ))}
    </ul>
  )
}
