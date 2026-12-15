// D07 / F03-C8 自定义域名规范化、合法性校验与确定性 TXT/CNAME 引导生成（客户端与服务端共用，无 Node 专属依赖）。

export type DomainBindingStatus = 'pending_txt' | 'txt_verified' | 'caa_blocked' | 'conflict_occupied' | 'ssl_active'

export interface DomainHealthEvent {
  readonly id: string
  readonly hostname: string
  readonly kind: 'bind' | 'txt_check' | 'caa_check' | 'unbind'
  readonly level: 'info' | 'warn' | 'error'
  readonly summary: string
  readonly at: string
}

export interface CustomDomainItem {
  readonly hostname: string
  readonly txtRecordName: string
  readonly txtRecordValue: string
  readonly cnameTarget: string
  readonly status: DomainBindingStatus
  readonly identityConfirmed: boolean
  readonly createdAt: string
}

export type DomainValidationResult =
  | {
      readonly ok: true
      readonly hostname: string
      readonly txtRecordName: string
      readonly txtRecordValue: string
      readonly cnameTarget: string
    }
  | {
      readonly ok: false
      readonly reasonCode: 'empty' | 'ip_not_allowed' | 'reserved_suffix' | 'invalid_format'
    }

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const RESERVED_SUFFIXES = ['.local', '.localhost', '.internal', '.invalid', '.pages.dev', '.workers.dev']
const CNAME_TARGET = 'edge.trade-platform.example'

function fnv1aHex16(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= ch ^ (i & 0xff)
    h2 = Math.imul(h2, 0x01000193) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

export function normalizeCandidateHostname(raw: string): string {
  let s = raw.trim().toLowerCase()
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  const slashIdx = s.search(/[/?#]/)
  if (slashIdx >= 0) s = s.slice(0, slashIdx)
  const colonIdx = s.indexOf(':')
  if (colonIdx >= 0) s = s.slice(0, colonIdx)
  return s.replace(/^\.+|\.+$/g, '')
}

export function validateCustomDomainHostname(raw: string): DomainValidationResult {
  const hostname = normalizeCandidateHostname(raw)
  if (!hostname) return { ok: false, reasonCode: 'empty' }
  if (hostname === 'localhost' || IPV4_RE.test(hostname) || hostname.includes(':')) {
    return { ok: false, reasonCode: 'ip_not_allowed' }
  }
  if (RESERVED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { ok: false, reasonCode: 'reserved_suffix' }
  }
  if (hostname.length > 253 || !hostname.includes('.')) {
    return { ok: false, reasonCode: 'invalid_format' }
  }
  const labels = hostname.split('.')
  if (labels.length < 2 || labels.some((label) => !HOST_LABEL_RE.test(label))) {
    return { ok: false, reasonCode: 'invalid_format' }
  }
  const tld = labels[labels.length - 1] ?? ''
  if (tld.length < 2 || /^\d+$/.test(tld)) {
    return { ok: false, reasonCode: 'invalid_format' }
  }

  return {
    ok: true,
    hostname,
    txtRecordName: `_platform-verify.${hostname}`,
    txtRecordValue: `platform-domain-verify=${fnv1aHex16(`domain:${hostname}`)}`,
    cnameTarget: CNAME_TARGET,
  }
}
