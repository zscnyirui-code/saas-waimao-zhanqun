// The one list of trades a merchant can choose at sign-up. No imports: the website, the sign-up form and the server
// all read it, also in browser bundles. `@platform/industry-packs` calls small appliances `appliance`.

export const SIGNUP_INDUSTRIES = [
  'lighting',
  'small_appliance',
  'machinery',
  'furniture',
  'textiles',
  'electronics',
  'beauty_personal_care',
  'building_materials',
  'auto_parts',
  'packaging',
] as const

export type SignupIndustry = (typeof SIGNUP_INDUSTRIES)[number]

/** Names as the console shows them. The database holds its own names for the packs; new trades use these. */
export const INDUSTRY_NAMES: Readonly<Record<SignupIndustry, { readonly en: string; readonly 'zh-CN': string }>> = {
  lighting: { en: 'Lighting', 'zh-CN': '照明灯具' },
  small_appliance: { en: 'Small Appliances', 'zh-CN': '小家电' },
  machinery: { en: 'Industrial Machinery', 'zh-CN': '工业机械' },
  furniture: { en: 'Furniture', 'zh-CN': '家居家具' },
  textiles: { en: 'Textiles & Apparel', 'zh-CN': '纺织服饰' },
  electronics: { en: 'Electronics', 'zh-CN': '电子电气' },
  beauty_personal_care: { en: 'Beauty & Personal Care', 'zh-CN': '美妆个护' },
  building_materials: { en: 'Building Materials', 'zh-CN': '建筑建材' },
  auto_parts: { en: 'Auto Parts', 'zh-CN': '汽车配件' },
  packaging: { en: 'Packaging', 'zh-CN': '包装制品' },
}

/** A value from a link, cookie, request body or stored row: a trade only by its exact code, or the website's old `appliances` */
export function parseIndustry(value: unknown): SignupIndustry | undefined {
  if (value === 'appliances') return 'small_appliance'
  return SIGNUP_INDUSTRIES.find((code) => code === value)
}
