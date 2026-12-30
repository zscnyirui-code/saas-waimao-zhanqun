// Names of the block properties that packages/i18n has no label for, and of the choices inside them.
import { MESSAGES } from '@platform/i18n'
import type { EditorLocale } from './fields.tsx'

const LABELS: Record<string, { 'zh-CN': string; en: string }> = {
  productIds: { 'zh-CN': '产品', en: 'Products' },
  productId: { 'zh-CN': '产品', en: 'Product' },
  categoryId: { 'zh-CN': '产品分类', en: 'Category' },
  headers: { 'zh-CN': '表头', en: 'Column headings' },
  rows: { 'zh-CN': '行', en: 'Rows' },
  values: { 'zh-CN': '各列内容', en: 'Values' },
  plan: { 'zh-CN': '价格方案', en: 'Price plan' },
  tiers: { 'zh-CN': '档位', en: 'Tiers' },
  features: { 'zh-CN': '包含内容', en: "What's included" },
  name: { 'zh-CN': '名称', en: 'Name' },
  summary: { 'zh-CN': '简介', en: 'Summary' },
  price: { 'zh-CN': '价格', en: 'Price' },
  quantityLabel: { 'zh-CN': '数量', en: 'Quantity' },
  paymentMethods: { 'zh-CN': '付款方式', en: 'Payment methods' },
  slots: { 'zh-CN': '可约时间', en: 'Time slots' },
  wizardSteps: { 'zh-CN': '步骤名称', en: 'Step names' },
  suggestions: { 'zh-CN': '搜索建议', en: 'Search suggestions' },
  regions: { 'zh-CN': '出口地区', en: 'Regions' },
  currencies: { 'zh-CN': '币种', en: 'Currencies' },
  publishedFactsSummary: { 'zh-CN': '客服可引用的事实', en: 'Facts the chat may quote' },
  images: { 'zh-CN': '图片', en: 'Pictures' },
  photo: { 'zh-CN': '照片', en: 'Photo' },
  logo: { 'zh-CN': '标志', en: 'Logo' },
  cover: { 'zh-CN': '封面图', en: 'Cover picture' },
  options: { 'zh-CN': '选项', en: 'Options' },
  choices: { 'zh-CN': '选项', en: 'Choices' },
  bullets: { 'zh-CN': '要点', en: 'Points' },
  results: { 'zh-CN': '成果', en: 'Results' },
  stepNumber: { 'zh-CN': '步骤序号', en: 'Step number' },
  rating: { 'zh-CN': '评分', en: 'Rating' },
  defaultOpen: { 'zh-CN': '默认展开', en: 'Open at first' },
  // the kinds of a source or a plan
  'kind.all': { 'zh-CN': '全部产品', en: 'All products' },
  'kind.category': { 'zh-CN': '一个分类的产品', en: 'Products of one category' },
  'kind.current_category': { 'zh-CN': '当前分类页的产品', en: 'Products of the category page it is on' },
  'kind.manual': { 'zh-CN': '我挑选的产品', en: 'Products I choose' },
  'kind.current_product': { 'zh-CN': '当前产品页的产品', en: 'The product of the page it is on' },
  'kind.product': { 'zh-CN': '指定一个产品', en: 'One product I choose' },
  'kind.rows': { 'zh-CN': '逐行绑定已确认事实', en: 'Rows of confirmed facts' },
  'kind.ladder': { 'zh-CN': '按数量阶梯报价', en: 'Price by quantity' },
  'kind.tiers': { 'zh-CN': '合作档位', en: 'Tiers' },
  'kind.sample': { 'zh-CN': '样品价', en: 'Sample price' },
}

/** The name of a property for the merchant; the property's own name when there is none */
export function fieldLabel(key: string, locale: EditorLocale): string {
  const props = (MESSAGES[locale] as unknown as { editor?: { props?: Record<string, string> } }).editor?.props
  if (props && Object.hasOwn(props, key)) return props[key] as string
  return (Object.hasOwn(LABELS, key) ? LABELS[key]?.[locale] : undefined) ?? key
}

/** Fields that stay read-only on purpose, and what the merchant is told instead */
const LOCKED: Record<string, { 'zh-CN': string; en: string }> = {
  'CertificateWall.source': {
    'zh-CN': '自动显示全部已确认且未过期的证书。增减证书请到事实账本。',
    en: 'Shows every confirmed certificate that has not expired. Add or remove certificates in the fact ledger.',
  },
  'ChatLauncher.publishedFactsSummary': {
    'zh-CN': '客服只引用已确认的事实，由事实账本自动提供。',
    en: 'The chat quotes only confirmed facts, taken from the fact ledger.',
  },
}

export function lockedFieldNote(blockType: string, key: string, locale: EditorLocale): string | undefined {
  return LOCKED[`${blockType}.${key}`]?.[locale]
}
