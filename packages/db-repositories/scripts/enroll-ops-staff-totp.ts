// 给一名已存在的平台员工绑定运营台验证器（在服务器上由操作人本人在终端里运行）：
//   APP_PROFILE=local node packages/db-repositories/scripts/enroll-ops-staff-totp.ts <员工邮箱> [--replace]
// 连库与种子加密主密钥和运营台一致，都来自 .data/secrets.json；只有运营台服务另外设了
// OPS_SESSION_SECRET / OPS_TOTP_ENCRYPTION_KEY 时，运行前才要设成同样的值。密钥只打印这一次到当前终端，不落任何文件或日志。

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

/** 和 infra/deploy/run-ops.mjs 经同一个 buildAppEnv 拼环境：连库账号与会话密钥都和正在运行的运营台一致 */
export async function opsCliEnv(baseEnv: Readonly<Record<string, string | undefined>>, secrets: Readonly<Record<string, string>>): Promise<NodeJS.ProcessEnv> {
  const { buildAppEnv } = await import(new URL('../../../tools/dev/app-env.mjs', import.meta.url).href)
  const built = buildAppEnv({
    baseEnv,
    def: { name: 'ops', port: 3300, db: 'ops', env: { APP_PROFILE: baseEnv.APP_PROFILE ?? '', NODE_ENV: 'production' } },
    secrets,
    pgPort: Number(baseEnv.PGPORT || 54329),
    dbName: baseEnv.PGDATABASE || 'platform',
  })
  if (!built.ok) throw new Error(built.message)
  return built.env
}

async function main(): Promise<number> {
  // 输出被重定向或进管道时密钥会落进文件或日志，写库之前就拒绝
  if (!process.stdout.isTTY) {
    console.error('Run this in an interactive terminal: the key must not be redirected to a file or log.')
    return 2
  }
  const env = await opsCliEnv(process.env, JSON.parse(readFileSync(new URL('../../../.data/secrets.json', import.meta.url), 'utf8')))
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
