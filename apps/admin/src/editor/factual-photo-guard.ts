// 编辑器“产品实拍位”素材守卫（Figma 116:254 editGuard / mobGuard）：
// 不修改已冻结的 @platform/sitespec 接口，在 apps/admin 素材选择器层识别实拍图位并按素材来源（origin / isFactualDepiction）拦截 AI 合成图与非实拍图库图。

export type AssetOriginKind = 'UPLOADED' | 'MERCHANT_UPLOAD' | 'AI_GENERATED' | 'AI_EDITED' | 'LICENSED_STOCK' | 'STOCK_LICENSED'

export type GuardSurface = 'desktop' | 'mobile'
export type GuardLocale = 'zh-CN' | 'en'

export interface EditorMediaAsset {
  readonly assetId: string
  readonly alt?: string
  readonly label?: string
  readonly origin: AssetOriginKind
  readonly isFactualDepiction?: boolean
  readonly skuCode?: string
  readonly thumbnailUrl?: string
  /** false: buyers cannot see this photo yet (not confirmed as public, or still waiting for the virus scan) */
  readonly publicReady?: boolean
  /** whether this member may approve photos for the website (same permission as the photo page's button) */
  readonly canApprove?: boolean
  /** set when approving cannot help: the picture cannot be used on the website at all */
  readonly cannotUse?: 'ai' | 'other'
}

export interface FactualPhotoGuardCopy {
  readonly title: string
  readonly description: string
  readonly allowedBadge: string
  readonly allowedLabel: string
  readonly allowedDetail: string
  readonly blockedBadge: string
  readonly blockedLabel: string
  readonly blockedDetail: string
  readonly nonFactualDetail: string
}

export type FactualPhotoGuardDecision =
  | {
      readonly allowed: true
      readonly factualPhotoSlot: boolean
      readonly reason: 'not_factual_slot' | 'factual_upload_allowed'
    }
  | {
      readonly allowed: false
      readonly factualPhotoSlot: true
      readonly reason: 'ai_asset_forbidden' | 'non_factual_asset_forbidden'
      readonly title: string
      readonly description: string
      readonly badge: string
      readonly detail: string
    }

// The places that show real goods, a real factory or real proof, by section. A place covers everything under it
// ('media' covers 'media.images.1'); list positions do not count. Product and Factory are the upload screen's slot kinds.
const FACTUAL_SLOTS: Readonly<Record<string, readonly string[]>> = {
  Hero: ['media'],
  Image: ['image'],
  ProductGallery: ['images'],
  FactoryGallery: ['items'],
  CertificateWall: ['items'],
  CustomerLogos: ['items'],
  Product: ['product'],
  Factory: ['factory'],
}
// for a field named without its section
const FACTUAL_FIELD_RE = /(?:product|gallery|hero|factory)|(?:^|[._-])(sku|workshop|photo|mainimage)(?:[._-]|$)/i

/** Whether a picture picked by hand for this place must be a real photo of the merchant */
export function isFactualPhotoSlot(input: { blockType?: string; fieldName: string }): boolean {
  const field = input.fieldName
    .trim()
    .split('.')
    .filter((part) => !/^\d+$/.test(part))
    .join('.')
  if (!field) return false
  if (!input.blockType) return FACTUAL_FIELD_RE.test(field)
  return (FACTUAL_SLOTS[input.blockType] ?? []).some((slot) => field === slot || field.startsWith(`${slot}.`))
}

/** 桌面端 editGuard 与手机端 mobGuard 守卫文案（对齐 Figma 116:254） */
export function getFactualPhotoGuardCopy(locale: GuardLocale, surface: GuardSurface): FactualPhotoGuardCopy {
  if (locale === 'en') {
    if (surface === 'mobile') {
      return {
        title: 'Change main photo',
        description: 'AI-generated images are not allowed in factual photo slots.',
        allowedBadge: 'Allowed',
        allowedLabel: 'SKU-linked real photo',
        allowedDetail: 'Keeps photo provenance; saves to draft first.',
        blockedBadge: 'Unavailable',
        blockedLabel: 'AI-generated scene',
        blockedDetail: 'Only allowed in decorative slots, cannot replace real product photos.',
        nonFactualDetail: 'Only merchant-uploaded real photos can be used in factual photo slots.',
      }
    }
    return {
      title: 'Product real-photo slot · Select asset',
      description: 'Asset origin determines whether it can be used in this slot.',
      allowedBadge: 'Allowed',
      allowedLabel: 'Merchant-uploaded real photo linked to current SKU',
      allowedDetail: 'Alt text describes visible objects; numeric claims cite confirmed facts.',
      blockedBadge: 'Blocked',
      blockedLabel: 'AI-generated scene image',
      blockedDetail: 'Cannot be used as a real product photo or represent a model or factory.',
      nonFactualDetail: 'Non-factual or stock imagery cannot be used as a real product or factory photo.',
    }
  }

  if (surface === 'mobile') {
    return {
      title: '更换主图',
      description: '实拍位不允许使用 AI 合成图。',
      allowedBadge: '可选',
      allowedLabel: 'SKU 关联实拍',
      allowedDetail: '保留拍摄来源；选取后先保存草稿。',
      blockedBadge: '不可选',
      blockedLabel: 'AI 合成场景',
      blockedDetail: '只用于允许的场景位，不能代替商品实拍。',
      nonFactualDetail: '实拍位仅允许使用商户上传的真实拍摄照片。',
    }
  }

  return {
    title: '产品实拍位 · 选择素材',
    description: '素材来源直接决定这个位置能否使用。',
    allowedBadge: '可选',
    allowedLabel: '商户上传并关联当前 SKU 的实拍图',
    allowedDetail: '替代文本描述可见物体，数值引用已确认事实。',
    blockedBadge: '阻断',
    blockedLabel: 'AI 合成场景图',
    blockedDetail: '不当作产品实拍，不以合成图冒充型号或工厂。',
    nonFactualDetail: '非实拍或商业图库素材不可用于产品或工厂实拍位。',
  }
}

/** What the pickers say about a picture the published site would leave out (`publicReady === false`). */
export const NOT_APPROVED_COPY = {
  en: {
    badge: 'Not approved',
    label: 'Not approved for the website yet',
    detail: 'This picture is not approved for the website yet, or is still waiting for the virus scan. The published site leaves it out until then.',
    approve: 'Approve it on its picture page →',
    ask: 'Ask someone who manages products to approve it.',
    cannotLabel: 'Cannot be used on the website',
    ai: 'AI pictures cannot be used there, so the published site leaves this one out. Choose a real photo.',
    other: 'This file cannot be approved for the website, so the published site leaves it out. Choose a real photo.',
  },
  'zh-CN': {
    badge: '未批准',
    label: '还没有批准用于网站',
    detail: '这张图片还没有批准用于网站，或还在等病毒扫描。发布后网站会先略去它。',
    approve: '到图片页批准 →',
    ask: '请让能管理产品的同事批准它。',
    cannotLabel: '不能用于网站',
    ai: '这里不能用 AI 生成的图片，发布后网站会略去它。请换一张实拍照片。',
    other: '这个文件不能批准用于网站，发布后网站会略去它。请换一张实拍照片。',
  },
} as const satisfies Record<GuardLocale, Record<string, string>>

export function isAiOrigin(origin: AssetOriginKind): boolean {
  return origin === 'AI_GENERATED' || origin === 'AI_EDITED'
}

/** 校验待选素材能否放入当前槽位：实拍位拦截 AI 合成图与非实拍图 */
export function evaluateFactualPhotoSelection(input: {
  factualPhotoSlot: boolean
  asset: EditorMediaAsset
  locale: GuardLocale
  surface: GuardSurface
}): FactualPhotoGuardDecision {
  if (!input.factualPhotoSlot) {
    return { allowed: true, factualPhotoSlot: false, reason: 'not_factual_slot' }
  }
  const copy = getFactualPhotoGuardCopy(input.locale, input.surface)
  if (isAiOrigin(input.asset.origin)) {
    return {
      allowed: false,
      factualPhotoSlot: true,
      reason: 'ai_asset_forbidden',
      title: copy.title,
      description: copy.description,
      badge: copy.blockedBadge,
      detail: copy.blockedDetail,
    }
  }
  const isMerchantUpload = input.asset.origin === 'UPLOADED' || input.asset.origin === 'MERCHANT_UPLOAD'
  if (!isMerchantUpload || input.asset.isFactualDepiction === false) {
    return {
      allowed: false,
      factualPhotoSlot: true,
      reason: 'non_factual_asset_forbidden',
      title: copy.title,
      description: copy.description,
      badge: copy.blockedBadge,
      detail: copy.nonFactualDetail,
    }
  }
  return { allowed: true, factualPhotoSlot: true, reason: 'factual_upload_allowed' }
}
