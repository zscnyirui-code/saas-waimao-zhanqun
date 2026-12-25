// 给一名已存在的平台员工绑定运营台验证器（在服务器上由操作人本人在终端里运行）：
//   APP_PROFILE=local node packages/db-repositories/scripts/enroll-ops-staff-totp.ts <员工邮箱> [--replace]
// 连库与种子加密主密钥和运营台一致：口令取自 .data/secrets.json，OPS_SESSION_SECRET / OPS_TOTP_ENCRYPTION_KEY
// 如果运营台服务设了，运行前也要设成同样的值。密钥只打印这一次到当前终端，不落任何文件或日志。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { connectOpsDbFromEnv } from '../src/ops-platform-wiring.ts'
import { enrollOpsStaffTotpFactorInDb, findOpsStaffByEmailInDb, generateOpsStaffTotpProvisioningBundle } from '../src/ops-staff-auth-factor-repo.ts'

const USAGE = 'Usage: node packages/db-repositories/scripts/enroll-ops-staff-totp.ts <staff-email> [--replace]'

export async function enrollOpsStaffFromCli(
  db: Db,
  argv: readonly string[],
  print: (line: string) => void,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  const replace = argv.includes('--replace')
  const [email, ...extra] = argv.filter((arg) => arg !== '--replace')
  if (!email || email.startsWith('-') || extra.length) {
    print(USAGE)
    return 2
  }
  const staff = await findOpsStaffByEmailInDb(db, { email })
  if (!staff) {
    print(`No platform staff account for ${email}. Nothing was changed.`)
    return 1
  }
  if (staff.hasTotpFactor && !replace) {
    print(`${staff.email} already has an authenticator. Nothing was changed. Add --replace to issue a new key (the old one stops working).`)
    return 1
  }
  const bundle = generateOpsStaffTotpProvisioningBundle(staff.email)
  await enrollOpsStaffTotpFactorInDb(db, { staffId: staff.staffId, base32Key: bundle.base32Key, env })
  print(`Authenticator enrolled for ${staff.email} (${staff.role}). The key is shown only now:`)
  print(`  Setup key: ${bundle.base32Key}`)
  print(`  Setup link: ${bundle.otpauthUri}`)
  print('Add it to the authenticator app (time based, 6 digits, 30 seconds), then clear this terminal.')
  return 0
}

async function main(): Promise<number> {
  // 输出被重定向或进管道时密钥会落进文件或日志，写库之前就拒绝
  if (!process.stdout.isTTY) {
    console.error('Run this in an interactive terminal: the key must not be redirected to a file or log.')
    return 2
  }
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' }
  if (!env.DATABASE_URL) {
    // 运营台服务用同一个函数拼连库环境
    const { buildAppEnv } = await import(new URL('../../../tools/dev/app-env.mjs', import.meta.url).href)
    const secrets = JSON.parse(readFileSync(new URL('../../../.data/secrets.json', import.meta.url), 'utf8'))
    const built = buildAppEnv({
      baseEnv: env,
      def: { name: 'ops', port: 3300, db: 'ops', env: { APP_PROFILE: env.APP_PROFILE ?? '', NODE_ENV: 'production' } },
      secrets,
      pgPort: Number(env.PGPORT || 54329),
      dbName: env.PGDATABASE || 'platform',
    })
    if (!built.ok) {
      console.error(built.message)
      return 1
    }
    Object.assign(env, built.env)
  }
  const db = await connectOpsDbFromEnv(env)
  try {
    return await enrollOpsStaffFromCli(db, process.argv.slice(2), (line) => console.log(line), env)
  } finally {
    await db.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main()
}
