// C8-01 naming rules for platform subdomains: reserved words, famous brands and look-alike spellings.

/** C8-01 系统保留子域词（基础设施、后台入口、邮箱服务与平台敏感路径） */
export const RESERVED_SUBDOMAIN_WORDS = new Set([
  'admin',
  'api',
  'www',
  'ops',
  'mail',
  'billing',
  'support',
  'cdn',
  'static',
  'app',
  'auth',
  'login',
  'signup',
  'register',
  'dashboard',
  'console',
  'portal',
  'status',
  'health',
  'metrics',
  'docs',
  'help',
  'blog',
  'shop',
  'store',
  'media',
  'assets',
  'img',
  'images',
  'files',
  'storage',
  'edge',
  'worker',
  'webhook',
  'webhooks',
  'smtp',
  'imap',
  'pop',
  'pop3',
  'ftp',
  'sftp',
  'ssh',
  'ns1',
  'ns2',
  'dns',
  'mx',
  'spf',
  'dkim',
  'dmarc',
  'ssl',
  'tls',
  'vpn',
  'proxy',
  'dev',
  'staging',
  'prod',
  'test',
  'sandbox',
  'local',
  'localhost',
  'root',
  'sys',
  'system',
  'internal',
  'platform',
  'official',
  'security',
  'abuse',
  'postmaster',
  'webmaster',
  'hostmaster',
  'noreply',
  'no-reply',
  'legal',
  'privacy',
  'terms',
  'payments',
  'pay',
  'checkout',
  'wallet',
  'oauth',
  'sso',
  'graphql',
  'rest',
  'sites',
  'storefront',
])

/** C8-01 受保护的知名科技、支付、电商及灯饰小家电品牌词库 */
const PROTECTED_BRANDS = new Set([
  'google',
  'apple',
  'microsoft',
  'amazon',
  'meta',
  'facebook',
  'instagram',
  'whatsapp',
  'youtube',
  'tiktok',
  'paypal',
  'stripe',
  'visa',
  'mastercard',
  'amex',
  'shopify',
  'alibaba',
  'aliexpress',
  'temu',
  'shein',
  'ebay',
  'walmart',
  'fedex',
  'dhl',
  'ups',
  'usps',
  'cloudflare',
  'openai',
  'anthropic',
  'claude',
  'gemini',
  'netflix',
  'tesla',
  'nvidia',
  'intel',
  'samsung',
  'sony',
  'huawei',
  'xiaomi',
  'philips',
  'signify',
  'osram',
  'cree',
  'nichia',
  'ledvance',
  'zumtobel',
  'tridonic',
  'thorn',
  'acuity',
  'cooper',
  'eaton',
  'hubbell',
  'lutron',
  'dyson',
  'bosch',
  'siemens',
  'panasonic',
  'toshiba',
  'midea',
  'haier',
  'gree',
  'hisense',
  'tcl',
  'whirlpool',
  'electrolux',
  'braun',
  'breville',
  'delonghi',
  'kitchenaid',
  'shark',
  'ninja',
  'irobot',
  'ecovacs',
  'roborock',
  'anker',
  'tuya',
])

const BRAND_MODIFIERS = new Set([
  'official',
  'support',
  'verify',
  'verified',
  'secure',
  'security',
  'login',
  'signin',
  'account',
  'service',
  'services',
  'pay',
  'payment',
  'shop',
  'store',
  'global',
  'direct',
  'help',
  'cloud',
  'auth',
  'portal',
])

/** Unicode 同形异义字映射表（西里尔、希腊及拉丁扩展字符折叠到 ASCII 原形） */
const HOMOGLYPH_CHAR_MAP: Readonly<Record<string, string>> = {
  // 西里尔小写字符
  '\u0430': 'a',
  '\u0432': 'b',
  '\u0435': 'e',
  '\u0451': 'e',
  '\u0454': 'e',
  '\u0456': 'i',
  '\u0457': 'i',
  '\u0458': 'j',
  '\u043a': 'k',
  '\u043c': 'm',
  '\u043d': 'h',
  '\u043e': 'o',
  '\u043f': 'n',
  '\u0440': 'p',
  '\u0441': 'c',
  '\u0442': 't',
  '\u0443': 'y',
  '\u0445': 'x',
  '\u0455': 's',
  '\u04bb': 'h',
  '\u04cf': 'l',
  '\u0501': 'd',
  '\u051b': 'q',
  '\u051d': 'w',
  // 希腊小写字符
  '\u03b1': 'a',
  '\u03b2': 'b',
  '\u03b5': 'e',
  '\u03b6': 'z',
  '\u03b7': 'n',
  '\u03b9': 'i',
  '\u03ba': 'k',
  '\u03bc': 'm',
  '\u03bd': 'v',
  '\u03bf': 'o',
  '\u03c1': 'p',
  '\u03c3': 'o',
  '\u03c4': 't',
  '\u03c5': 'u',
  '\u03c7': 'x',
  // 拉丁扩展同形字符
  '\u0131': 'i',
  '\u0142': 'l',
  '\u00f8': 'o',
  '\u00df': 'ss',
}

const LEET_BASE_MAP: Readonly<Record<string, string>> = {
  '0': 'o',
  '2': 'z',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '6': 'g',
  '7': 't',
  '8': 'b',
  '9': 'g',
}

function foldUnicodeHomoglyphs(input: string): string {
  const decomposed = input.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  let out = ''
  for (const ch of decomposed) {
    out += HOMOGLYPH_CHAR_MAP[ch] ?? ch
  }
  return out
}

function generateConfusableCandidates(unicodeFolded: string): readonly string[] {
  let baseLeet = ''
  for (const ch of unicodeFolded) {
    baseLeet += LEET_BASE_MAP[ch] ?? ch
  }
  const withL = baseLeet.replace(/1/g, 'l')
  const withI = baseLeet.replace(/1/g, 'i')
  const collapsedIl = baseLeet.replace(/[1il]/g, 'l')
  // Two letters that read as one: rnicrosoft, vvalmart
  const pairs = baseLeet.replace(/rn/g, 'm').replace(/vv/g, 'w')
  return [...new Set([unicodeFolded, withL, withI, collapsedIl, pairs])]
}

const BRAND_IL_SKELETONS = new Set([...PROTECTED_BRANDS].filter((b) => b.length >= 5).map((b) => b.replace(/[il]/g, 'l')))

export function matchesProtectedBrand(normalized: string): boolean {
  const unicodeFolded = foldUnicodeHomoglyphs(normalized)
  const candidates = generateConfusableCandidates(unicodeFolded)

  for (const candidate of candidates) {
    const compact = candidate.replace(/-/g, '')
    if (PROTECTED_BRANDS.has(candidate) || PROTECTED_BRANDS.has(compact)) {
      return true
    }

    const tokens = candidate.split('-').filter(Boolean)
    for (const token of tokens) {
      if (PROTECTED_BRANDS.has(token)) {
        return true
      }
    }

    // 处理无连字符的前后缀仿冒拼写，如 philipsofficial / paypallogin
    for (const brand of PROTECTED_BRANDS) {
      if (brand.length < 5) continue
      if (compact.startsWith(brand)) {
        const suffix = compact.slice(brand.length)
        if (BRAND_MODIFIERS.has(suffix)) return true
      }
      if (compact.endsWith(brand)) {
        const prefix = compact.slice(0, compact.length - brand.length)
        if (BRAND_MODIFIERS.has(prefix)) return true
      }
    }
  }

  // 针对混合 1/l/i 变体（如 ph1lips）对长度>=5的品牌做骨架比对
  const skeleton = unicodeFolded
    .split('')
    .map((ch) => LEET_BASE_MAP[ch] ?? ch)
    .join('')
    .replace(/[1il]/g, 'l')
  for (const token of skeleton.split('-').filter(Boolean)) {
    if (BRAND_IL_SKELETONS.has(token)) {
      return true
    }
  }
  if (BRAND_IL_SKELETONS.has(skeleton.replace(/-/g, ''))) {
    return true
  }

  return false
}
