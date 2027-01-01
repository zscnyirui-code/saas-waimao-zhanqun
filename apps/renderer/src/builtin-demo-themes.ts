// The themes of the twenty demo sites (demo1 to demo20), in the order of the demos. Each is a design of its own: its own
// paper, buttons and accent, its own pair of fonts, corners, density and shadow. They stand beside the fourteen themes of
// builtin-themes.ts and are found by getBuiltinThemeById like those. Every one is readable at 4.5:1 (checkContrast).
import { type Theme, type ThemeTokens, themeSchema } from '@platform/sitespec'

type Colors = readonly [
  primary: string,
  onPrimary: string,
  accent: string,
  onAccent: string,
  background: string,
  surface: string,
  text: string,
  textMuted: string,
  border: string,
]
type Font = ThemeTokens['font']
type Layout = Theme['layout']

interface Design {
  readonly industry: string
  readonly name: readonly [en: string, zh: string]
  readonly color: Colors
  /** heading, body, base size, scale, heading weight */
  readonly font: readonly [Font['heading'], Font['body'], number, number, Font['headingWeight']]
  readonly radius: readonly [sm: number, md: number, lg: number]
  /** unit, section padding, content width */
  readonly spacing: readonly [ThemeTokens['spacing']['unit'], ThemeTokens['spacing']['section'], number]
  readonly shadow: ThemeTokens['shadow']
  readonly layout: readonly [Layout['header'], Layout['hero'], Layout['productCard'], Layout['footer']]
}

const DESIGNS: readonly Design[] = [
  // demo1: a gallery wall. Warm paper, bronze green, brass; square, airy, serif.
  {
    industry: 'lighting',
    name: ['Gallery Light', '画廊光影'],
    color: ['#2f3d33', '#ffffff', '#7a5200', '#ffffff', '#fbfaf6', '#f1ede3', '#1f1d1a', '#57534a', '#d8d2c3'],
    font: ['noto-serif', 'source-sans', 18, 1.333, 500],
    radius: [0, 0, 0],
    spacing: [8, 'spacious', 1320],
    shadow: 'none',
    layout: ['centered', 'split', 'side-by-side', 'compact'],
  },
  // demo2: a machine shop. Cool steel grey and safety orange; square, dense, technical.
  {
    industry: 'machinery',
    name: ['Workshop Steel', '车间钢灰'],
    color: ['#22303c', '#ffffff', '#b45309', '#ffffff', '#eef1f3', '#ffffff', '#141b22', '#46535f', '#bcc6cf'],
    font: ['ibm-plex-sans', 'ibm-plex-sans', 15, 1.2, 700],
    radius: [0, 2, 2],
    spacing: [4, 'compact', 1360],
    shadow: 'none',
    layout: ['classic', 'boxed', 'image-top', 'columns'],
  },
  // demo3: a warm living room. Cream, walnut and olive; round, airy, all serif.
  {
    industry: 'furniture',
    name: ['Warm Oak', '暖橡居家'],
    color: ['#70421f', '#ffffff', '#52611f', '#ffffff', '#f8efe0', '#ecdab9', '#2e2016', '#5f4b3a', '#dcc7a8'],
    font: ['noto-serif', 'noto-serif', 17, 1.25, 600],
    radius: [12, 20, 32],
    spacing: [8, 'spacious', 1160],
    shadow: 'soft',
    layout: ['centered', 'split', 'image-top', 'centered'],
  },
  // demo4: a dyer's studio. Undyed paper, indigo and madder.
  {
    industry: 'textiles',
    name: ['Indigo Atelier', '靛蓝工坊'],
    color: ['#2a2980', '#ffffff', '#9b2335', '#ffffff', '#f2eee8', '#e6dfd4', '#1a1933', '#4f4c66', '#cbc2b3'],
    font: ['noto-serif', 'inter', 16, 1.3, 700],
    radius: [2, 4, 8],
    spacing: [6, 'normal', 1240],
    shadow: 'soft',
    layout: ['split', 'full-bleed', 'overlay', 'columns'],
  },
  // demo5: a circuit board at night. Green-black and signal green; dense.
  {
    industry: 'electronics',
    name: ['Signal Green', '信号绿屏'],
    color: ['#4ade80', '#052e16', '#f0abfc', '#3b0764', '#06130e', '#0f241b', '#e8f7ee', '#a7c4b4', '#25453a'],
    font: ['ibm-plex-sans', 'system', 15, 1.2, 600],
    radius: [2, 4, 6],
    spacing: [4, 'compact', 1280],
    shadow: 'none',
    layout: ['classic', 'boxed', 'side-by-side', 'compact'],
  },
  // demo6: a herb garden. Sage paper, forest and terracotta; soft and round.
  {
    industry: 'beauty_personal_care',
    name: ['Soft Botanic', '植物柔光'],
    color: ['#2f5d46', '#ffffff', '#a44127', '#ffffff', '#f0f5ec', '#dfe9d8', '#1d2b22', '#45584b', '#bfd0b9'],
    font: ['noto-serif', 'manrope', 17, 1.25, 500],
    radius: [16, 24, 40],
    spacing: [8, 'spacious', 1100],
    shadow: 'soft',
    layout: ['split', 'split', 'image-top', 'centered'],
  },
  // demo7: raw concrete. Stone grey, black and a red mark; square, heavy, loud.
  {
    industry: 'building_materials',
    name: ['Concrete Bold', '混凝土重字'],
    color: ['#18181b', '#ffffff', '#b91c1c', '#ffffff', '#e4e2dd', '#d3d0c9', '#111113', '#3f3f46', '#a8a49b'],
    font: ['manrope', 'manrope', 17, 1.41, 800],
    radius: [0, 0, 0],
    spacing: [8, 'normal', 1400],
    shadow: 'none',
    layout: ['split', 'full-bleed', 'overlay', 'compact'],
  },
  // demo8: the pit lane. Charcoal, red and yellow; square, dense.
  {
    industry: 'auto_parts',
    name: ['Racing Red', '赛道红黑'],
    color: ['#d0211c', '#ffffff', '#facc15', '#1c1917', '#121212', '#202020', '#f5f5f4', '#bdbab5', '#3a3a3a'],
    font: ['inter', 'inter', 16, 1.333, 800],
    radius: [0, 0, 2],
    spacing: [4, 'compact', 1320],
    shadow: 'strong',
    layout: ['classic', 'full-bleed', 'side-by-side', 'columns'],
  },
  // demo9: a paper mill. Kraft, dark brown and bottle green; plain and small-cornered.
  {
    industry: 'packaging',
    name: ['Kraft Paper', '牛皮纸本色'],
    color: ['#46301a', '#ffffff', '#1c5b37', '#ffffff', '#eadcc0', '#dfcca6', '#2a1d0f', '#4d3a24', '#bfa77c'],
    font: ['source-sans', 'system', 17, 1.2, 700],
    radius: [2, 3, 4],
    spacing: [6, 'compact', 1140],
    shadow: 'none',
    layout: ['classic', 'boxed', 'image-top', 'centered'],
  },
  // demo10: a fifties kitchen. Mint, tomato and navy; round and cheerful.
  {
    industry: 'small_appliance',
    name: ['Retro Kitchen', '复古厨房'],
    color: ['#b6311a', '#ffffff', '#1e3a5f', '#ffffff', '#e8f5f1', '#fdf6e3', '#14302d', '#3f5a56', '#b5d5cc'],
    font: ['noto-serif', 'noto-sans', 16, 1.333, 700],
    radius: [12, 18, 28],
    spacing: [6, 'normal', 1200],
    shadow: 'strong',
    layout: ['centered', 'boxed', 'image-top', 'columns'],
  },
  // demo11: a night shift under sodium lamps. Deep navy, amber and cyan.
  {
    industry: 'lighting',
    name: ['Night Shift', '夜班灯火'],
    color: ['#fbbf24', '#1a1302', '#67e8f9', '#083344', '#0a1020', '#151e36', '#f1f5fb', '#b4c0d6', '#2c3a5c'],
    font: ['manrope', 'inter', 16, 1.25, 700],
    radius: [8, 14, 22],
    spacing: [6, 'normal', 1240],
    shadow: 'strong',
    layout: ['split', 'full-bleed', 'overlay', 'columns'],
  },
  // demo12: an engineering drawing. Blueprint blue, white lines, chalk orange.
  {
    industry: 'machinery',
    name: ['Blueprint', '蓝图工程'],
    color: ['#e8f0ff', '#0d2447', '#ff9f6b', '#2b1000', '#0f2a52', '#183a6b', '#f4f8ff', '#bcd0ee', '#3d619a'],
    font: ['noto-sans', 'ibm-plex-sans', 16, 1.25, 600],
    radius: [0, 0, 2],
    spacing: [4, 'normal', 1200],
    shadow: 'none',
    layout: ['split', 'split', 'image-top', 'compact'],
  },
  // demo13: a white studio. Black, white and one cobalt; square, very airy.
  {
    industry: 'furniture',
    name: ['Quiet Monochrome', '静白单色'],
    color: ['#000000', '#ffffff', '#1f49d6', '#ffffff', '#ffffff', '#f5f5f5', '#141414', '#555555', '#e2e2e2'],
    font: ['manrope', 'system', 17, 1.41, 500],
    radius: [0, 0, 0],
    spacing: [8, 'spacious', 1440],
    shadow: 'none',
    layout: ['classic', 'full-bleed', 'overlay', 'compact'],
  },
  // demo14: spring silk. Blush, plum and jade; round and light.
  {
    industry: 'textiles',
    name: ['Blossom Silk', '樱色丝语'],
    color: ['#83184f', '#ffffff', '#0d6660', '#ffffff', '#fdf0f3', '#fadfe6', '#3a1226', '#6b3f55', '#f0c3d1'],
    font: ['noto-serif', 'source-sans', 18, 1.25, 500],
    radius: [12, 22, 36],
    spacing: [8, 'spacious', 1180],
    shadow: 'soft',
    layout: ['centered', 'split', 'overlay', 'centered'],
  },
  // demo15: a clean room. Ice white, electric blue and violet; neat.
  {
    industry: 'electronics',
    name: ['Clean Lab', '洁净实验'],
    color: ['#1d4ed8', '#ffffff', '#6d28d9', '#ffffff', '#f4f8ff', '#e3edff', '#0d1b3d', '#43527a', '#c3d4f5'],
    font: ['inter', 'inter', 16, 1.2, 600],
    radius: [8, 12, 20],
    spacing: [6, 'normal', 1200],
    shadow: 'soft',
    layout: ['classic', 'split', 'image-top', 'columns'],
  },
  // demo16: evening cosmetics. Aubergine, rose and gold.
  {
    industry: 'beauty_personal_care',
    name: ['Plum Evening', '墨紫夜色'],
    color: ['#f9a8d4', '#3b0a26', '#e9c46a', '#2b1d02', '#1b0f22', '#2d1b39', '#fbf1f8', '#d5bfd6', '#4b3160'],
    font: ['noto-serif', 'manrope', 17, 1.333, 600],
    radius: [14, 20, 32],
    spacing: [8, 'spacious', 1160],
    shadow: 'soft',
    layout: ['centered', 'boxed', 'side-by-side', 'centered'],
  },
  // demo17: fired clay. Sand, terracotta and deep teal.
  {
    industry: 'building_materials',
    name: ['Terracotta Earth', '陶土大地'],
    color: ['#9a3412', '#ffffff', '#0f5551', '#ffffff', '#fae3d2', '#f0cbae', '#33190b', '#63432d', '#d9b993'],
    font: ['source-sans', 'noto-sans', 17, 1.333, 700],
    radius: [4, 8, 12],
    spacing: [8, 'normal', 1180],
    shadow: 'soft',
    layout: ['classic', 'split', 'side-by-side', 'columns'],
  },
  // demo18: road signs. Sign blue and black on a highway yellow ground.
  {
    industry: 'auto_parts',
    name: ['Highway Yellow', '公路明黄'],
    color: ['#17366b', '#ffffff', '#111111', '#ffffff', '#fffdf2', '#ffe98a', '#111827', '#3f4350', '#d9b91c'],
    font: ['ibm-plex-sans', 'noto-sans', 16, 1.25, 800],
    radius: [2, 2, 2],
    spacing: [4, 'compact', 1280],
    shadow: 'strong',
    layout: ['split', 'boxed', 'image-top', 'compact'],
  },
  // demo19: a sweet shop. White and mint with magenta; very round.
  {
    industry: 'packaging',
    name: ['Fresh Pop', '鲜亮撞色'],
    color: ['#be185d', '#ffffff', '#0c6a85', '#ffffff', '#ffffff', '#dcf8ee', '#1a1225', '#4a4358', '#b8e6d5'],
    font: ['manrope', 'noto-sans', 16, 1.333, 800],
    radius: [16, 24, 40],
    spacing: [6, 'normal', 1240],
    shadow: 'soft',
    layout: ['classic', 'full-bleed', 'overlay', 'centered'],
  },
  // demo20: a graphite product sheet. Charcoal grey, lavender and mint.
  {
    industry: 'small_appliance',
    name: ['Graphite Tech', '石墨科技'],
    color: ['#a5b4fc', '#1e1b4b', '#5eead4', '#042f2e', '#26292f', '#323640', '#f3f4f6', '#c3c7d1', '#4a505d'],
    font: ['inter', 'manrope', 15, 1.25, 600],
    radius: [6, 10, 16],
    spacing: [6, 'compact', 1320],
    shadow: 'strong',
    layout: ['split', 'split', 'side-by-side', 'columns'],
  },
]

function toTheme({ industry, name: [en, zh], color, font, radius, spacing, shadow, layout }: Design, n: number): Theme {
  const [primary, onPrimary, accent, onAccent, background, surface, text, textMuted, border] = color
  const [heading, body, baseSize, scale, headingWeight] = font
  const [sm, md, lg] = radius
  const [unit, section, container] = spacing
  const [header, hero, productCard, footer] = layout
  return {
    id: `demo${n + 1}`,
    version: 1,
    name: { en, 'zh-CN': zh },
    industry,
    tokens: {
      color: { primary, onPrimary, accent, onAccent, background, surface, text, textMuted, border },
      font: { heading, body, baseSize, scale, headingWeight },
      radius: { sm, md, lg },
      spacing: { unit, section, container },
      shadow,
    },
    layout: { header, hero, productCard, footer },
    blockVariants: { Hero: hero, ProductGrid: productCard },
  }
}

export const DEMO_THEMES: readonly Theme[] = Object.freeze(DESIGNS.map((design, n) => Object.freeze(themeSchema.parse(toTheme(design, n)))))

const DEMO_IDS: ReadonlySet<string> = new Set(DEMO_THEMES.map((theme) => theme.id))

/** The one mark of a demo theme: only these sites are served their theme's fonts unasked and follow its heading scale */
export const isDemoTheme = (theme: Pick<Theme, 'id'>): boolean => DEMO_IDS.has(theme.id)
