// Ready-made combinations: the 20 pairings of demo1 to demo20. Each is an order of sections with the look of each one.
// The words and pictures are the library's own examples, so what is added publishes as it is, like any single section.
// A combination never touches the shop's colors and letters. The look a pairing was made with is offered apart from it.
import type { ThemeOverrides } from '@platform/sitespec'
import type { ComponentData, Config } from '@puckeditor/core'
import type { EditorLocale } from './fields.tsx'

type Hero = 'full-bleed' | 'split' | 'boxed'
type Cards = 'image-top' | 'side-by-side' | 'overlay'
type Font = NonNullable<NonNullable<ThemeOverrides['font']>['heading']>

const ORDERS = {
  A: ['Announcement', 'Hero', 'ProductGrid', 'FeatureStrip', 'CtaBanner', 'Subscribe', 'InquiryForm'],
  B: ['Announcement', 'Hero', 'Showcase', 'ProductGrid', 'CtaBanner', 'Subscribe', 'InquiryForm'],
  C: ['Announcement', 'Hero', 'ProductGrid', 'FeatureStrip', 'InquiryForm', 'Subscribe'],
  D: ['Announcement', 'Hero', 'ProductGrid', 'FeatureStrip', 'WhatsAppButton', 'Subscribe', 'InquiryForm'],
} as const satisfies Record<string, readonly string[]>

/** The accents of the template centre, by the names it saves them under */
const ACCENTS = { indigo: '#3730a3', ocean: '#075985', emerald: '#065f46', amber: '#92400e' } as const

export interface PresetCombination {
  readonly id: string
  readonly name: Readonly<Record<EditorLocale, string>>
  readonly order: keyof typeof ORDERS
  readonly bar: readonly [look: 'bar' | 'centered' | 'split', tone: 'info' | 'promo' | 'notice']
  readonly hero: Hero
  readonly products: readonly [look: Cards, inARow: 2 | 3 | 4]
  readonly signUp: 'inline' | 'band' | 'card'
  /** The colors and letters it was designed with; without fonts, the theme's own */
  readonly theme: string
  readonly accent: keyof typeof ACCENTS
  readonly fonts?: readonly [heading: Font, body: Font]
}

type Rest = Omit<PresetCombination, 'id' | 'name'>
const preset = (n: number, en: string, zh: string, rest: Rest): PresetCombination => ({ id: `demo${n}`, name: { en, 'zh-CN': zh }, ...rest })

export const PRESET_COMBINATIONS: readonly PresetCombination[] = [
  preset(1, 'LED lighting', 'LED 灯具', {
    order: 'A',
    bar: ['bar', 'info'],
    hero: 'full-bleed',
    products: ['image-top', 4],
    signUp: 'inline',
    theme: 'lighting-studio',
    accent: 'ocean',
  }),
  preset(2, 'Solar', '太阳能', {
    order: 'A',
    bar: ['split', 'notice'],
    hero: 'boxed',
    products: ['overlay', 2],
    signUp: 'band',
    theme: 'lighting-industrial',
    accent: 'amber',
  }),
  preset(3, 'Furniture', '家具', {
    order: 'C',
    bar: ['centered', 'promo'],
    hero: 'split',
    products: ['image-top', 2],
    signUp: 'card',
    theme: 'furniture-warm',
    accent: 'emerald',
    fonts: ['noto-serif', 'source-sans'],
  }),
  preset(4, 'Textiles', '纺织品', {
    order: 'D',
    bar: ['centered', 'notice'],
    hero: 'split',
    products: ['image-top', 4],
    signUp: 'inline',
    theme: 'textiles-ruby',
    accent: 'ocean',
    fonts: ['manrope', 'inter'],
  }),
  preset(5, 'Machinery', '机械设备', {
    order: 'B',
    bar: ['bar', 'notice'],
    hero: 'split',
    products: ['side-by-side', 2],
    signUp: 'inline',
    theme: 'machinery-midnight',
    accent: 'ocean',
    fonts: ['ibm-plex-sans', 'inter'],
  }),
  preset(6, 'Auto parts', '汽车配件', {
    order: 'B',
    bar: ['split', 'info'],
    hero: 'full-bleed',
    products: ['overlay', 4],
    signUp: 'band',
    theme: 'auto-parts-studio',
    accent: 'amber',
    fonts: ['noto-sans', 'noto-sans'],
  }),
  preset(7, 'Kitchenware', '厨房用品', {
    order: 'A',
    bar: ['centered', 'info'],
    hero: 'split',
    products: ['side-by-side', 2],
    signUp: 'card',
    theme: 'appliance-warmhome',
    accent: 'emerald',
  }),
  preset(8, 'Packaging', '包装', {
    order: 'C',
    bar: ['split', 'promo'],
    hero: 'full-bleed',
    products: ['side-by-side', 2],
    signUp: 'band',
    theme: 'packaging-forest',
    accent: 'indigo',
    fonts: ['source-sans', 'source-sans'],
  }),
  preset(9, 'Electronics', '电子产品', {
    order: 'D',
    bar: ['centered', 'info'],
    hero: 'boxed',
    products: ['image-top', 4],
    signUp: 'band',
    theme: 'electronics-midnight',
    accent: 'emerald',
    fonts: ['manrope', 'inter'],
  }),
  preset(10, 'Building materials', '建材', {
    order: 'B',
    bar: ['split', 'notice'],
    hero: 'boxed',
    products: ['image-top', 3],
    signUp: 'inline',
    theme: 'building-warm',
    accent: 'ocean',
    fonts: ['source-sans', 'source-sans'],
  }),
  preset(11, 'Toys', '玩具', {
    order: 'D',
    bar: ['centered', 'promo'],
    hero: 'full-bleed',
    products: ['image-top', 2],
    signUp: 'card',
    theme: 'appliance-minimal',
    accent: 'amber',
  }),
  preset(12, 'Sportswear', '运动服装', {
    order: 'B',
    bar: ['split', 'info'],
    hero: 'boxed',
    products: ['overlay', 4],
    signUp: 'band',
    theme: 'appliance-precision',
    accent: 'indigo',
  }),
  preset(13, 'Cosmetics packaging', '化妆品包装', {
    order: 'C',
    bar: ['bar', 'promo'],
    hero: 'split',
    products: ['overlay', 2],
    signUp: 'inline',
    theme: 'beauty-ruby',
    accent: 'indigo',
    fonts: ['noto-serif', 'inter'],
  }),
  preset(14, 'Farm equipment', '农业设备', {
    order: 'C',
    bar: ['split', 'promo'],
    hero: 'split',
    products: ['side-by-side', 2],
    signUp: 'inline',
    theme: 'lighting-architectural',
    accent: 'emerald',
    fonts: ['source-sans', 'source-sans'],
  }),
  preset(15, 'Pumps and valves', '泵与阀门', {
    order: 'A',
    bar: ['bar', 'notice'],
    hero: 'split',
    products: ['side-by-side', 2],
    signUp: 'inline',
    theme: 'appliance-precision',
    accent: 'amber',
    fonts: ['source-sans', 'source-sans'],
  }),
  preset(16, 'Ceramics', '陶瓷', {
    order: 'D',
    bar: ['centered', 'notice'],
    hero: 'full-bleed',
    products: ['image-top', 2],
    signUp: 'card',
    theme: 'lighting-architectural',
    accent: 'indigo',
  }),
  preset(17, 'Glass', '玻璃', {
    order: 'A',
    bar: ['bar', 'info'],
    hero: 'boxed',
    products: ['side-by-side', 2],
    signUp: 'inline',
    theme: 'auto-parts-studio',
    accent: 'emerald',
    fonts: ['manrope', 'manrope'],
  }),
  preset(18, 'Metal parts', '金属加工', {
    order: 'C',
    bar: ['bar', 'promo'],
    hero: 'split',
    products: ['side-by-side', 2],
    signUp: 'inline',
    theme: 'lighting-industrial',
    accent: 'ocean',
  }),
  preset(19, 'Care supplies', '护理用品', {
    order: 'B',
    bar: ['split', 'notice'],
    hero: 'split',
    products: ['side-by-side', 2],
    signUp: 'inline',
    theme: 'appliance-minimal',
    accent: 'indigo',
    fonts: ['noto-sans', 'noto-sans'],
  }),
  preset(20, 'Pet products', '宠物用品', {
    order: 'D',
    bar: ['centered', 'promo'],
    hero: 'boxed',
    products: ['side-by-side', 2],
    signUp: 'card',
    theme: 'beauty-ruby',
    accent: 'amber',
    fonts: ['noto-sans', 'noto-sans'],
  }),
]

/** How many of them stand in a list before all are asked for */
export const FIRST_READY = 3

/** The kinds of sections in it, from top to bottom */
export const presetTypes = (preset: PresetCombination): readonly string[] => ORDERS[preset.order]

/** Its sections, each starting as the library's own sample of it does in this editor */
export function presetBlocks(preset: PresetCombination, config: Pick<Config, 'components'>): ComponentData[] {
  const looks: Readonly<Record<string, object>> = {
    Announcement: { _variant: preset.bar[0], tone: preset.bar[1] },
    Hero: { _variant: preset.hero },
    Showcase: { _variant: 'tabs' },
    ProductGrid: { _variant: preset.products[0], columns: preset.products[1] },
    Subscribe: { _variant: preset.signUp },
  }
  return presetTypes(preset).map((type) => ({
    type,
    props: { ...structuredClone(config.components[type]?.defaultProps ?? {}), ...looks[type], id: `${preset.id}-${type}` },
  }))
}

/** The colors and letters it was designed with, in the form the site's look is saved in */
export const presetLook = ({ theme, accent, fonts }: PresetCombination): { themeId: string; overrides: ThemeOverrides } => ({
  themeId: theme,
  overrides: {
    color: { accent: ACCENTS[accent], onAccent: '#ffffff' },
    ...(fonts ? { font: { heading: fonts[0], body: fonts[1] } } : {}),
  },
})

const HERO_WORDS: Record<Hero, readonly [en: string, zh: string]> = {
  'full-bleed': ['Headline on a wide picture', '标题在整幅大图上'],
  split: ['Picture beside the headline', '标题旁边配图'],
  boxed: ['Headline and picture in a box', '标题和图片在方框里'],
}
const CARD_WORDS: Record<Cards, (inARow: number) => readonly [en: string, zh: string]> = {
  'image-top': (n) => [`${n} products in a row`, `产品一行 ${n} 个`],
  // these take the room they have, not a fixed number in a row
  'side-by-side': () => ['products with their words beside them', '产品图旁边配文字'],
  overlay: (n) => [`${n} products in a row, words on the pictures`, `产品一行 ${n} 个，文字在图上`],
}

/** How it looks, in a few words */
export function presetNote({ hero, products: [cards, inARow] }: PresetCombination, locale: EditorLocale): string {
  return locale === 'zh-CN' ? `${HERO_WORDS[hero][1]}，${CARD_WORDS[cards](inARow)[1]}` : `${HERO_WORDS[hero][0]}, ${CARD_WORDS[cards](inARow)[0]}`
}
