// What a section shows before the merchant has put anything of their own in it: simple drawings, and words that say what
// goes there. It is published as it stands on the canvas, so nothing here may pass for a fact about a shop: no name, figure
// or certificate, only "Your number" or "Certificate name". The editor runs this in the browser: no node modules here.
import type { SiteLocale } from '@platform/core'
import {
  STARTER_CC0_MEDIA,
  type StarterCc0MediaItem,
  type StarterCc0Role,
  starterCc0ById,
  starterCc0Drawing,
  starterCc0Label,
  starterCc0PictureForIndustry,
} from './starter-cc0-media.ts'

export { STARTER_CC0_MEDIA, type StarterCc0MediaItem, type StarterCc0Role, starterCc0ById, starterCc0Drawing, starterCc0Label, starterCc0PictureForIndustry }

const big = (body: string) => ({ width: 800, height: 600, body })

const DRAWINGS = {
  landscape: big(
    '<rect width="800" height="600" fill="#dbe7f3"/><circle cx="610" cy="160" r="70" fill="#f6d98a"/><path d="M0 600V430l190-160 170 140 150-110 290 230v70z" fill="#8fb0cc"/>',
  ),
  jar: big(
    '<rect width="800" height="600" fill="#e9e4f4"/><rect x="250" y="180" width="300" height="270" rx="28" fill="#a996d4"/><rect x="310" y="120" width="180" height="70" rx="20" fill="#8571b8"/>',
  ),
  lamp: big(
    '<rect width="800" height="600" fill="#dff0e6"/><path d="M280 330h240l-60-170H340z" fill="#7fb898"/><rect x="386" y="330" width="28" height="120" fill="#5c9676"/><rect x="310" y="450" width="180" height="26" rx="13" fill="#5c9676"/>',
  ),
  box: big(
    '<rect width="800" height="600" fill="#f7e8da"/><path d="M200 230l200-90 200 90v210l-200 90-200-90z" fill="#d9a679"/><path d="M200 230l200 90 200-90M400 320v210" fill="none" stroke="#b98253" stroke-width="12"/>',
  ),
  person: big(
    '<rect width="800" height="600" fill="#e6ebf0"/><circle cx="400" cy="230" r="100" fill="#9fb1c1"/><path d="M190 600c0-140 90-220 210-220s210 80 210 220z" fill="#9fb1c1"/>',
  ),
  // small: a logo is shown in the size of its file
  logo: {
    width: 160,
    height: 80,
    body: '<rect width="160" height="80" rx="8" fill="#eef1f4"/><circle cx="66" cy="40" r="22" fill="#a7b4c0"/><rect x="74" y="20" width="40" height="40" rx="6" fill="#7d8c9a" fill-opacity=".8"/>',
  },
  // dark: a banner has white words over its picture
  evening: big(
    '<rect width="800" height="600" fill="#1f3a4d"/><circle cx="620" cy="150" r="60" fill="#45677d"/><path d="M0 600V440l190-150 170 130 150-100 290 220v60z" fill="#152a39"/>',
  ),
  harbor: big(
    '<rect width="800" height="600" fill="#2b3052"/><path d="M420 430h330l-50 80H470z" fill="#1a1e38"/><path d="M500 350h70v80h-70zm80 0h70v80h-70zm-40-80h70v80h-70z" fill="#4a5184"/><rect y="510" width="800" height="90" fill="#1a1e38"/>',
  ),
  hall: big(
    '<rect width="800" height="600" fill="#24423a"/><path d="M400 210l180-90 180 90v300H400z" fill="#17302a"/><path d="M450 300h70v70h-70zm95 0h70v70h-70zm95 0h70v70h-70z" fill="#42695d"/><rect y="510" width="800" height="90" fill="#17302a"/>',
  ),
} as const

export type ExampleDrawing = keyof typeof DRAWINGS

const drawn = ({ width, height, body }: { width: number; height: number; body: string }) => ({
  src: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${body}</svg>`)}`,
  width,
  height,
})

/** They stand where a picture of the merchant's library would, under ids that no library has */
const ID_OF = Object.fromEntries(Object.keys(DRAWINGS).map((name, n) => [name, `00000000-0000-4000-8000-0000000e000${n + 1}`])) as Record<
  ExampleDrawing,
  string
>
const DRAWING_BY_ID = new Map(Object.entries(DRAWINGS).map(([name, drawing]) => [ID_OF[name as ExampleDrawing].replaceAll('-', ''), drawn(drawing)]))

/** An example drawing with its size, or undefined for a picture of the merchant's */
export const exampleDrawing = (assetId: string): { src: string; width: number; height: number } | undefined =>
  DRAWING_BY_ID.get(assetId.replaceAll('-', '').toLowerCase()) ?? starterCc0Drawing(assetId)
export const examplePictureSrc = (assetId: string): string | undefined => exampleDrawing(assetId)?.src

const words = (en: string, cn: string, tw: string) => ({ en, 'zh-CN': cn, 'zh-TW': tw })

const WORDS = {
  picture: words('Example picture', '示例图片', '示例圖片'),
  product: words('Your product', '您的产品', '您的產品'),
  productText: words('One line about this product', '用一句话介绍这款产品', '用一句話介紹這款產品'),
  number: words('Your number', '您的数字', '您的數字'),
  numberLabel: words('What this number is', '这个数字代表什么', '這個數字代表什麼'),
  value: words('Your value', '您的数值', '您的數值'),
  size: words('Size', '尺寸', '尺寸'),
  material: words('Material', '材料', '材料'),
  weight: words('Weight', '重量', '重量'),
  certificate: words('Certificate name', '证书名称', '證書名稱'),
  certificateIssuer: words('Who issued it', '由谁颁发', '由誰核發'),
  certificateNumber: words('Certificate number', '证书编号', '證書編號'),
} as const
export type ExampleWord = keyof typeof WORDS

/** English on a page in a language that has no wording of its own yet */
export const exampleWord = (word: ExampleWord, locale: SiteLocale): string => (WORDS[word] as Partial<Record<SiteLocale, string>>)[locale] ?? WORDS[word].en

export const examplePicture = (drawing: ExampleDrawing, locale: SiteLocale): { assetId: string; alt: string } => ({
  assetId: ID_OF[drawing],
  alt: exampleWord('picture', locale),
})

/** The pictures for things to sell, in turn */
export const exampleProductPicture = (n: number, locale: SiteLocale) => examplePicture((['jar', 'lamp', 'box'] as const)[n % 3] as ExampleDrawing, locale)

/** Stands where a quote needs the record of where it was said: nothing was said yet, so nothing marks it as checked */
export const EXAMPLE_REF = 'example'

/**
 * Pictures side by side in a section added from the library, whoever's they are. The site's stylesheet has no rule for
 * these lists: it puts every picture in its full size below the last one, and older sections keep that look.
 */
export const pictureRow = (count: number, kind: 'logos' | 'photos'): string => {
  // two beside each other on a phone; a few pictures do not grow to fill a wide screen
  const [narrowest, widest] = kind === 'logos' ? ['max(7rem,11%)', 10] : ['max(9rem,22%)', 18]
  const columns = `repeat(auto-fit,minmax(min(100%,${narrowest}),1fr))`
  return ` style="display:grid;grid-template-columns:${columns};gap:1rem;max-width:${count * (widest + 1)}rem;align-items:center;list-style:none;margin:0;padding:0"`
}
