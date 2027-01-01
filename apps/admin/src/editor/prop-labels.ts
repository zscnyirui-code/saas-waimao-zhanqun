// The name of a property, as the settings and the message of a refused save show it.
import { MESSAGES } from '@platform/i18n'

type Locale = 'zh-CN' | 'en'

/** Names that the shared messages do not have: list properties, and the parts of an entry of a list */
const OWN_LABELS: Record<Locale, Readonly<Record<string, string>>> = {
  'zh-CN': {
    productIds: '产品',
    examplePictures: '示例产品的图片',
    headers: '列标题',
    rows: '表格内容',
    plan: '价格方案',
    paymentMethods: '付款方式',
    slots: '可选时间',
    wizardSteps: '步骤',
    suggestions: '搜索建议',
    regions: '地区',
    currencies: '货币',
    values: '取值',
    options: '选项',
    choices: '可选项',
    bullets: '要点',
    results: '成果',
    label: '标签',
    value: '数值',
    href: '链接地址',
    newTab: '新窗口打开',
    kind: '类型',
    rating: '评分',
    stepNumber: '步骤序号',
    defaultOpen: '默认展开',
  },
  en: {
    productIds: 'Products',
    examplePictures: 'Pictures of the sample products',
    headers: 'Column headings',
    rows: 'Table rows',
    plan: 'Price plans',
    paymentMethods: 'Payment methods',
    slots: 'Times to choose from',
    wizardSteps: 'Steps',
    suggestions: 'Search suggestions',
    regions: 'Regions',
    currencies: 'Currencies',
    values: 'Values',
    options: 'Options',
    choices: 'Choices',
    bullets: 'Bullet points',
    results: 'Results',
    label: 'Label',
    value: 'Value',
    href: 'Address',
    newTab: 'Open in new tab',
    kind: 'Kind',
    rating: 'Rating',
    stepNumber: 'Step number',
    defaultOpen: 'Open at first',
  },
}

/** 属性名的本地化标签，缺省回退到属性名 */
export function propLabel(key: string, locale: Locale): string {
  const props = (MESSAGES[locale] as unknown as { editor?: { props?: Record<string, string> } }).editor?.props
  if (props && Object.hasOwn(props, key)) return props[key] as string
  return OWN_LABELS[locale][key] ?? key
}
