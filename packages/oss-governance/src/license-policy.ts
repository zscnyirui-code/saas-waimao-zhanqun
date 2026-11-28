// J5-02 许可证分类策略判定：ALLOWED / CONDITIONAL_NETWORK_ONLY / FORBIDDEN

export type LicensePolicyVerdict = 'ALLOWED' | 'CONDITIONAL_NETWORK_ONLY' | 'FORBIDDEN'

const ALLOWED_SPDX = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BSD-3-Clause-Clear',
  '0BSD',
  'ISC',
  'MPL-2.0',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Zlib',
  'Python-2.0',
  'PostgreSQL',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'CC-BY-4.0',
  'CC-BY-3.0',
  'W3C',
  'WTFPL',
])

const CONDITIONAL_PATTERNS = [/^AGPL-/i, /^GPL-/i, /^LGPL-/i, /^EPL-/i, /^CDDL-/i, /^EUPL-/i, /^OSL-/i, /^CC-BY-SA-/i]

const FORBIDDEN_PATTERNS = [
  /\bBUSL\b/i,
  /^BUSL-/i,
  /\bBSL-1\.1\b/i,
  /\bSSPL\b/i,
  /^SSPL-/i,
  /commons[-_\s]?clause/i,
  /elastic/i,
  /sustainable[-_\s]?use/i,
  /\bpolyform\b/i,
  /^CC-BY-NC/i,
  /\bunlicensed\b/i,
  /proprietary/i,
  /internal\s+use\s+only/i,
  /no\s+multi-?tenant/i,
  /multi-?tenant\s+hosting/i,
  /non-?commercial/i,
  /不得多租户|不得对外托管|只限内部使用|禁止商用/,
]

const KNOWN_PERMISSIVE_EXCEPTIONS = new Set(
  [
    'LLVM-exception',
    'Classpath-exception-2.0',
    'GCC-exception-2.0',
    'GCC-exception-3.1',
    'Autoconf-exception-2.0',
    'Autoconf-exception-3.0',
    'Bison-exception-2.2',
    'Font-exception-2.0',
    'Libtool-exception',
    'Linux-syscall-note',
    'LZMA-exception',
    'OCaml-LGPL-linking-exception',
    'openvpn-openssl-exception',
    'Qt-GPL-exception-1.0',
    'Qt-LGPL-exception-1.1',
    'WxWindows-exception-3.1',
    'Swift-exception',
    'eCos-exception-2.0',
    'FLTK-exception',
    'freertos-exception-2.0',
    'GPL-3.0-linking-exception',
    'GPL-3.0-linking-source-exception',
    'GPL-CC-1.0',
    'LGPL-3.0-linking-exception',
    'Universal-FOSS-exception-1.0',
    'u-boot-exception-2.0',
    'mif-exception',
    'Bootloader-exception',
    'erlang-otp-linking-exception',
    'GStreamer-exception-2005',
    'GStreamer-exception-2008',
    'KiCad-libraries-exception',
    'SHL-2.0',
    'SHL-2.1',
  ].map((item) => item.toLowerCase()),
)

const RANK: Record<LicensePolicyVerdict, number> = {
  ALLOWED: 0,
  CONDITIONAL_NETWORK_ONLY: 1,
  FORBIDDEN: 2,
}

function worstVerdict(a: LicensePolicyVerdict, b: LicensePolicyVerdict): LicensePolicyVerdict {
  return RANK[a] >= RANK[b] ? a : b
}

function bestVerdict(a: LicensePolicyVerdict, b: LicensePolicyVerdict): LicensePolicyVerdict {
  return RANK[a] <= RANK[b] ? a : b
}

function classifySingleToken(id: string): LicensePolicyVerdict {
  const trimmed = id.trim()
  if (!trimmed) return 'FORBIDDEN'
  if (FORBIDDEN_PATTERNS.some((re) => re.test(trimmed))) return 'FORBIDDEN'
  if (ALLOWED_SPDX.has(trimmed) || ALLOWED_SPDX.has(trimmed.replace(/\+$/, ''))) return 'ALLOWED'
  if (CONDITIONAL_PATTERNS.some((re) => re.test(trimmed))) return 'CONDITIONAL_NETWORK_ONLY'
  return 'FORBIDDEN'
}

export function classifyLicensePolicy(licenseTextOrSpdx: string): LicensePolicyVerdict {
  const raw = licenseTextOrSpdx.trim()
  if (!raw) return 'FORBIDDEN'
  if (FORBIDDEN_PATTERNS.some((re) => re.test(raw))) return 'FORBIDDEN'

  const tokens = raw.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').trim().split(/\s+/)
  const ops = new Set(['AND', 'OR', 'WITH', '(', ')'])
  let index = 0

  const parsePrimary = (): LicensePolicyVerdict => {
    if (tokens[index] === '(') {
      index++
      const inner = parseOr()
      if (tokens[index] === ')') index++
      return inner
    }
    const words: string[] = []
    while (index < tokens.length) {
      const tok = tokens[index]
      if (!tok || ops.has(tok)) break
      words.push(tok)
      index++
    }
    const verdict = classifySingleToken(words.join(' '))
    if (tokens[index] === 'WITH') {
      index++
      const exWords: string[] = []
      while (index < tokens.length) {
        const tok = tokens[index]
        if (!tok || ops.has(tok)) break
        exWords.push(tok)
        index++
      }
      const exText = exWords.join(' ').trim()
      if (!exText || FORBIDDEN_PATTERNS.some((re) => re.test(exText))) {
        return 'FORBIDDEN'
      }
      if (!KNOWN_PERMISSIVE_EXCEPTIONS.has(exText.toLowerCase())) {
        return 'FORBIDDEN'
      }
    }
    return verdict
  }

  const parseAnd = (): LicensePolicyVerdict => {
    let verdict = parsePrimary()
    while (tokens[index] === 'AND') {
      index++
      verdict = worstVerdict(verdict, parsePrimary())
    }
    return verdict
  }

  function parseOr(): LicensePolicyVerdict {
    let verdict = parseAnd()
    while (tokens[index] === 'OR') {
      index++
      verdict = bestVerdict(verdict, parseAnd())
    }
    return verdict
  }

  const result = parseOr()
  return index < tokens.length ? 'FORBIDDEN' : result
}
