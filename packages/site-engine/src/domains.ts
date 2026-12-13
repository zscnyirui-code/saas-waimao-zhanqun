// C8 平台子域名防仿冒校验（含西里尔/希腊同形字与 leetspeak 折叠）、T1 自定义域名申请、TXT 先验后切与孤儿 CNAME 清扫。

import { AppError, assertTrust, type TrustLevel } from '@platform/core'
import { assertSafeIdentifier, assertValidCustomHostname, getOrCreateTenantState, normalizeHostname, type SiteEngineState } from './shared.ts'
import type { BoundDomainRecord, SiteEngine, SiteEngineDeps, SubdomainCheckResult } from './types.ts'

// R-061 / 0965：未另设上限时，默认可登记两个自有域名（如根域与 www）。
const DEFAULT_MAX_CUSTOM_DOMAINS_PER_TENANT = 2

/** C8-01 系统保留子域词（基础设施、后台入口、邮箱服务与平台敏感路径） */
const RESERVED_SUBDOMAIN_WORDS = new Set([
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
  return [...new Set([unicodeFolded, withL, withI, collapsedIl])]
}

const BRAND_IL_SKELETONS = new Set([...PROTECTED_BRANDS].filter((b) => b.length >= 5).map((b) => b.replace(/[il]/g, 'l')))

function matchesProtectedBrand(normalized: string): boolean {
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

const STRUCTURAL_LABEL_RE = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{1,61}[\p{L}\p{N}])?$/u
const ASCII_DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/

export function createDomainHandlers(
  deps: SiteEngineDeps,
  state: SiteEngineState,
): Pick<SiteEngine, 'validatePlatformSubdomain' | 'allocatePlatformSubdomain' | 'requestCustomDomain' | 'verifyDomainTxtAndActivate' | 'sweepDanglingDomains'> {
  const platformRoot = normalizeHostname(deps.platformSiteRootDomain)
  const adminDomain = normalizeHostname(deps.adminControlPlaneDomain)
  const maxCustomDomains = deps.maxCustomDomainsPerTenant ?? DEFAULT_MAX_CUSTOM_DOMAINS_PER_TENANT

  const validatePlatformSubdomain = (label: string): SubdomainCheckResult => {
    const normalizedLabel = label.trim().toLowerCase()

    if (normalizedLabel.length < 3 || normalizedLabel.length > 63) {
      return { allowed: false, normalizedLabel, reasonCode: 'invalid_length' }
    }

    if (RESERVED_SUBDOMAIN_WORDS.has(normalizedLabel)) {
      return { allowed: false, normalizedLabel, reasonCode: 'reserved_word' }
    }

    // 先检查标签轮廓（不允许连字符首尾、点、下划线、空格、标点等），再于 ASCII 检查前拦截同形字仿冒
    if (!STRUCTURAL_LABEL_RE.test(normalizedLabel)) {
      return { allowed: false, normalizedLabel, reasonCode: 'invalid_chars' }
    }

    if (matchesProtectedBrand(normalizedLabel)) {
      return { allowed: false, normalizedLabel, reasonCode: 'brand_impersonation' }
    }

    if (!ASCII_DNS_LABEL_RE.test(normalizedLabel)) {
      return { allowed: false, normalizedLabel, reasonCode: 'invalid_chars' }
    }

    return { allowed: true, normalizedLabel }
  }

  const allocatePlatformSubdomain = (tenantId: string, label: string): string => {
    const tid = assertSafeIdentifier(tenantId, 'tenantId')
    const check = validatePlatformSubdomain(label)
    if (!check.allowed) {
      throw new AppError('validation_failed', `subdomain "${label}" rejected: ${check.reasonCode ?? 'invalid'}`, {
        reasonCode: check.reasonCode,
        normalizedLabel: check.normalizedLabel,
      })
    }

    const fqdn = `${check.normalizedLabel}.${platformRoot}`
    const existingOwner = state.subdomainOwnerByHost.get(fqdn)
    if (existingOwner && existingOwner !== tid) {
      throw new AppError('conflict', `subdomain ${fqdn} is already allocated to another tenant`)
    }

    state.subdomainOwnerByHost.set(fqdn, tid)
    const tenant = getOrCreateTenantState(state, tid)
    tenant.platformSubdomains.add(fqdn)

    // 若在发布之后才分配平台子域，尽量同步路由指针到 edgeKv
    if (tenant.liveReleaseId !== null) {
      const liveRelease = tenant.releases.get(tenant.liveReleaseId)
      if (liveRelease) {
        void deps.edgeKv.putRoute({
          hostname: fqdn,
          tenantId: tid,
          releaseId: liveRelease.releaseId,
          storagePrefix: liveRelease.storagePrefix,
        })
      }
    }

    return fqdn
  }

  const requestCustomDomain = async (input: {
    tenantId: string
    trustLevel: TrustLevel
    hostname: string
    safeBrowsingFlagged?: boolean
  }): Promise<BoundDomainRecord> => {
    const tid = assertSafeIdentifier(input.tenantId, 'tenantId')

    // C8-02：绑自有域名最低要求 T1 企业核验
    assertTrust(input.trustLevel, 'domain.bind_custom')

    // C8-10：安全浏览命中风险直接拦截
    if (input.safeBrowsingFlagged === true) {
      throw new AppError('validation_failed', 'custom domain flagged by safe browsing check', {
        hostname: input.hostname,
      })
    }

    const normalizedHost = assertValidCustomHostname(input.hostname)

    if (normalizedHost === adminDomain || normalizedHost === platformRoot || normalizedHost.endsWith(`.${platformRoot}`)) {
      throw new AppError('validation_failed', `hostname ${normalizedHost} cannot be bound as a custom domain`)
    }

    const existingDomain = state.customDomainsByHost.get(normalizedHost)
    if (existingDomain && existingDomain.tenantId !== tid) {
      throw new AppError('conflict', `hostname ${normalizedHost} is already bound to another tenant`)
    }

    // C8-11：统计当前租户已登记自定义域名数，防止超出限额
    let tenantDomainCount = 0
    for (const record of state.customDomainsByHost.values()) {
      if (record.tenantId === tid) {
        tenantDomainCount += 1
      }
    }
    if (!existingDomain && tenantDomainCount >= maxCustomDomains) {
      throw new AppError('precondition_failed', `tenant ${tid} reached custom domain limit (${maxCustomDomains})`, {
        limit: maxCustomDomains,
        current: tenantDomainCount,
      })
    }

    const tenant = getOrCreateTenantState(state, tid)
    tenant.trustLevel = input.trustLevel

    const sslRes = await deps.customDomain.requestHostnameSsl({
      tenantId: tid,
      hostname: normalizedHost,
    })

    // C8-12：明确告知保留并禁止修改或删除既有邮件 MX 记录
    const dnsSetupGuideNote =
      `请在 DNS 服务商处添加 TXT 验证记录：主机记录 "${sslRes.txtRecordName}"，记录值 "${sslRes.txtRecordValue}"；` +
      `验证通过后再添加 CNAME 指向 "${platformRoot}"。重要提示：请保留原有的邮件 MX 记录，不要修改或删除既有 MX 记录，以免影响企业邮箱正常收发。`

    const record: BoundDomainRecord = {
      hostname: normalizedHost,
      tenantId: tid,
      isPrimary: existingDomain?.isPrimary ?? false,
      txtRecordName: sslRes.txtRecordName,
      txtRecordValue: sslRes.txtRecordValue,
      txtVerified: false,
      sslStatus: 'PENDING_TXT',
      safeBrowsingFlagged: false,
      dnsSetupGuideNote,
    }

    state.customDomainsByHost.set(normalizedHost, record)
    return record
  }

  const verifyDomainTxtAndActivate = async (input: {
    tenantId: string
    hostname: string
    observedTxtValues: readonly string[]
    makePrimary?: boolean
  }): Promise<BoundDomainRecord> => {
    const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
    const normalizedHost = assertValidCustomHostname(input.hostname)
    const record = state.customDomainsByHost.get(normalizedHost)

    if (!record) {
      throw new AppError('not_found', `custom domain ${normalizedHost} not found`)
    }
    if (record.tenantId !== tid) {
      throw new AppError('forbidden', `custom domain ${normalizedHost} does not belong to tenant ${tid}`)
    }

    // C8-04：TXT 记录先验后切流量；未匹配前绝不写入 edgeKv
    const matched = input.observedTxtValues.some((val) => val.trim() === record.txtRecordValue)
    if (!matched) {
      throw new AppError('validation_failed', `TXT verification record mismatch for ${normalizedHost}`, {
        expectedName: record.txtRecordName,
      })
    }

    let nextPrimary = record.isPrimary
    if (input.makePrimary === true) {
      for (const [host, existing] of state.customDomainsByHost.entries()) {
        if (existing.tenantId === tid && host !== normalizedHost && existing.isPrimary) {
          state.customDomainsByHost.set(host, { ...existing, isPrimary: false })
        }
      }
      nextPrimary = true
    }

    const updated: BoundDomainRecord = {
      ...record,
      isPrimary: nextPrimary,
      txtVerified: true,
      sslStatus: 'ACTIVE',
    }
    state.customDomainsByHost.set(normalizedHost, updated)

    // 激活后若租户已有已发布版本，立刻写入 edgeKv 路由指针
    const tenant = state.tenants.get(tid)
    if (tenant?.liveReleaseId) {
      const liveRelease = tenant.releases.get(tenant.liveReleaseId)
      if (liveRelease) {
        await deps.edgeKv.putRoute({
          hostname: normalizedHost,
          tenantId: tid,
          releaseId: liveRelease.releaseId,
          storagePrefix: liveRelease.storagePrefix,
        })
      }
    }

    return updated
  }

  const sweepDanglingDomains = async (
    activeTenantIds: ReadonlySet<string>,
    externalPointedHostnames: readonly string[],
  ): Promise<{ readonly unboundHostnames: readonly string[] }> => {
    const unbound = new Set<string>()

    // 1. 清理内部已登记但租户不再活跃的自定义域名
    for (const [host, record] of [...state.customDomainsByHost.entries()]) {
      if (!activeTenantIds.has(record.tenantId)) {
        await deps.edgeKv.deleteRoute(host, record.tenantId)
        state.customDomainsByHost.delete(host)
        unbound.add(host)
      }
    }

    // 2. 清理内部已登记但租户不再活跃的平台子域名
    for (const [host, ownerTenantId] of [...state.subdomainOwnerByHost.entries()]) {
      if (!activeTenantIds.has(ownerTenantId)) {
        await deps.edgeKv.deleteRoute(host, ownerTenantId)
        state.subdomainOwnerByHost.delete(host)
        unbound.add(host)
      }
    }

    // 3. 清理非活跃租户的运行时状态缓存
    for (const tenantId of [...state.tenants.keys()]) {
      if (!activeTenantIds.has(tenantId)) {
        state.tenants.delete(tenantId)
      }
    }

    // 4. C8-08：扫描外部仍指向平台的 CNAME 列表，解绑或登记孤儿域名，绝不触碰活跃租户
    for (const rawHost of externalPointedHostnames) {
      const host = normalizeHostname(rawHost)
      if (!host) continue

      const activeCustom = state.customDomainsByHost.get(host)
      if (activeCustom && activeTenantIds.has(activeCustom.tenantId)) {
        continue
      }
      const activeSubOwner = state.subdomainOwnerByHost.get(host)
      if (activeSubOwner && activeTenantIds.has(activeSubOwner)) {
        continue
      }

      const pointer = await deps.edgeKv.resolveHost(host)
      if (pointer) {
        if (activeTenantIds.has(pointer.tenantId)) {
          continue
        }
        await deps.edgeKv.deleteRoute(host, pointer.tenantId)
      }

      unbound.add(host)
    }

    return { unboundHostnames: [...unbound].sort() }
  }

  return {
    validatePlatformSubdomain,
    allocatePlatformSubdomain,
    requestCustomDomain,
    verifyDomainTxtAndActivate,
    sweepDanglingDomains,
  }
}
