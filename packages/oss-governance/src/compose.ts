import type { SelfHostedContainerSpec } from './types.ts'

function hasExternalEgress(domains: readonly string[]): boolean {
  return domains.some((d) => !d.trim().endsWith('.internal'))
}

export function renderSelfHostedComposeYaml(specs: readonly SelfHostedContainerSpec[]): string {
  const lines: string[] = [
    '# J5 / FRZ-07 R1 九个有状态自托管开源系统加固编排清单（由 @platform/oss-governance 生成）',
    '# 所有镜像均强制锁定 @sha256: 摘要，启用只读根文件系统、ALL 权限丢弃与 no-new-privileges。',
    'name: trade-platform-selfhosted',
    '',
    'services:',
  ]

  const allSecretRefs = new Set<string>()

  for (const spec of specs) {
    const externalEgress = hasExternalEgress(spec.egressAllowlistDomains)
    const allowlistText = spec.egressAllowlistDomains.join(',') || 'none'
    const excludedText = spec.excludedProprietaryPaths.join(',') || 'none'

    lines.push(`  ${spec.key}:`)
    lines.push(`    image: ${spec.imageWithDigest}`)
    lines.push('    restart: unless-stopped')
    lines.push('    read_only: true')
    lines.push('    cap_drop:')
    lines.push('      - ALL')
    lines.push('    security_opt:')
    lines.push('      - no-new-privileges:true')
    lines.push('    tmpfs:')
    lines.push('      - /tmp:rw,noexec,nosuid,size=64m')
    lines.push('    networks:')
    lines.push('      - selfhosted_internal')
    if (externalEgress) {
      lines.push('      - selfhosted_egress')
    }
    lines.push('    environment:')
    lines.push('      APP_PROFILE: $' + '{APP_PROFILE:-production}')
    lines.push(`      EGRESS_ALLOWLIST: "${allowlistText}"`)
    if (spec.mountedSecretRefs.length > 0) {
      lines.push('    secrets:')
      for (const refName of spec.mountedSecretRefs) {
        lines.push(`      - ${refName}`)
        allSecretRefs.add(refName)
      }
    }
    lines.push('    labels:')
    lines.push(`      platform.service.key: "${spec.key}"`)
    lines.push(`      platform.license.spdx: "${spec.licenseSpdx}"`)
    lines.push(`      platform.backup.unified: "${String(spec.includedInUnifiedBackup)}"`)
    lines.push(`      platform.fallback.module: "${spec.fallbackBuiltinModule}"`)
    lines.push(`      platform.excluded.proprietary: "${excludedText}"`)
    lines.push('')
  }

  lines.push('networks:')
  lines.push('  selfhosted_internal:')
  lines.push('    driver: bridge')
  lines.push('    internal: true')
  lines.push('  selfhosted_egress:')
  lines.push('    driver: bridge')
  lines.push('')
  lines.push('secrets:')
  for (const refName of [...allSecretRefs].sort()) {
    lines.push(`  ${refName}:`)
    lines.push('    external: true')
  }
  lines.push('')

  return lines.join('\n')
}
