// 站点设置（C1-01）：主题、导航、页脚、语言、默认搜索信息、第三方统计。
// 页头和页脚是站点级的，每一页都带，所以商户删不掉（C1-06）。

import { SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { SITESPEC_SCHEMA_VERSION } from './page.ts'
import { analyticsSchema, idSchema, imageSchema, linkSchema, localized, safeUrl, textOrFact } from './primitives.ts'
import { themeOverridesSchema } from './theme.ts'

const navLeaf = z.strictObject({ label: localized(40), link: linkSchema })
const navItem = z.strictObject({ label: localized(40), link: linkSchema.optional(), children: z.array(navLeaf).max(12).optional() })

export const SOCIAL_PLATFORMS = ['facebook', 'instagram', 'linkedin', 'youtube', 'tiktok', 'x', 'pinterest', 'whatsapp', 'wechat', 'zalo'] as const

/** How the whole site moves: one choice for every section. A site that never chose moves as DEFAULT_SITE_MOTION says. */
export const SITE_MOTION_THEMES = ['quiet', 'lively', 'premium'] as const
export const SITE_MOTION_SPEEDS = ['slow', 'normal', 'fast'] as const
export const siteMotionSchema = z.strictObject({ theme: z.enum(SITE_MOTION_THEMES), enabled: z.boolean(), speed: z.enum(SITE_MOTION_SPEEDS) })
export type SiteMotion = z.infer<typeof siteMotionSchema>
export const DEFAULT_SITE_MOTION: SiteMotion = Object.freeze({ theme: 'quiet', enabled: true, speed: 'normal' })

export const siteSettingsSchema = z.strictObject({
  schemaVersion: z.literal(SITESPEC_SCHEMA_VERSION),
  theme: z.strictObject({ id: z.string().regex(/^[a-z][a-z0-9-]{2,39}$/), overrides: themeOverridesSchema.optional() }),
  defaultLocale: z.enum(SITE_LOCALES),
  locales: z.array(z.enum(SITE_LOCALES)).min(1).max(SITE_LOCALES.length),
  header: z.strictObject({
    /** 站点名称：没有标志图时页头首页链接显示它 */
    name: localized(60).optional(),
    logo: imageSchema.nullable(),
    nav: z.array(navItem).max(8),
    languageSwitcher: z.boolean(),
    /** 页头上的询盘按钮：开着就算一个询盘入口 */
    inquiryButton: z.strictObject({ enabled: z.boolean(), label: localized(30) }),
  }),
  footer: z.strictObject({
    columns: z.array(z.strictObject({ title: localized(40), links: z.array(navLeaf).min(1).max(10) })).max(5),
    /** 法律链接：隐私政策和使用条款必须有，指向站内的页面 */
    legal: z.strictObject({ privacyPageId: idSchema, termsPageId: idSchema, morePageIds: z.array(idSchema).max(6).optional() }),
    copyright: localized(160),
    social: z.array(z.strictObject({ platform: z.enum(SOCIAL_PLATFORMS), url: safeUrl })).max(10),
    /** 页面里有 AI 生成的图片或视频时，页脚带一句标注（C10） */
    aiNotice: z.boolean(),
  }),
  /** 联系方式可以绑定公司事实，也可以手写 */
  contact: z.strictObject({
    email: textOrFact(200).optional(),
    phone: textOrFact(40).optional(),
    whatsapp: z.string().regex(/^\+[0-9]{6,15}$/).optional(),
    address: textOrFact(300).optional(),
  }),
  seo: z.strictObject({
    /** 页面标题的套用格式，%s 换成各页自己的标题 */
    titleTemplate: localized(80),
    defaultDescription: localized(320),
    ogImage: imageSchema.optional(),
  }),
  analytics: analyticsSchema,
  motion: siteMotionSchema.optional(),
})
export type SiteSettings = z.infer<typeof siteSettingsSchema>
