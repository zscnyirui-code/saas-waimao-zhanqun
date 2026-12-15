// 纯文案与类型模块（无 'use client'，供 RSC 与客户端组件共用）。
// 对应 Figma 7mr9fvY1SlHWP3QUu2ndvK [312:169828] 商户内容工作台 6 态画框（CT/D.* & CT/M.*）。
import en from '@/app/products/messages/content-states-en.json'
import zhCN from '@/app/products/messages/content-states-zh-CN.json'

export const PRODUCT_CONTENT_STATE_KINDS = [
  'variant_source_required',
  'packaging_fields',
  'packaging_saved',
  'price_expired',
  'price_private',
  'version_compare',
] as const

export type ProductContentStateKind = (typeof PRODUCT_CONTENT_STATE_KINDS)[number]
export type ProductContentStateCopy = typeof zhCN

export function getProductContentStateCopy(locale: string): ProductContentStateCopy {
  return locale === 'en' ? en : zhCN
}
