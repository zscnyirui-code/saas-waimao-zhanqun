// 空库上没有任何员工能登录运营台（价目表、汇率都得在运营台发布）。在服务器的仓库根目录跑一次，建第一位平台管理员：
//   APP_PROFILE=<与运营台相同，测试服是 local> node infra/deploy/create-first-staff.ts <邮箱> <姓名>
// 连接串和会话密钥从 .data/secrets.json 按 run-ops.mjs 的同一套办法得出（验证器密钥要用运营台解得开的那把钥匙加密）。
// 验证器密钥只打印这一次。库里已有员工时拒绝（之后的员工在运营台里管理）。
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connectFromEnv } from '../../packages/db/src/index.ts'
import { encryptOpsTotpSeedBytes, resolveOpsTotpCipherKey } from '../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { buildAppEnv } from '../../tools/dev/app-env.mjs'

const [email = '', name = ''] = process.argv.slice(2).map((v) => v.trim())
if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || !name) {
  console.error('用法：node infra/deploy/create-first-staff.ts <邮箱> <姓名>')
  process.exit(2)
}
const lower = email.toLowerCase()
const built = buildAppEnv({
  baseEnv: process.env,
  def: { name: 'ops', db: 'ops', env: { APP_PROFILE: process.env.APP_PROFILE } },
  secrets: JSON.parse(readFileSync(new URL('../../.data/secrets.json', import.meta.url), 'utf8')),
  pgPort: Number(process.env.PGPORT || 54329),
  dbName: process.env.PGDATABASE || 'platform',
})
if (!built.ok) throw new Error(built.message)
const cipherKey = resolveOpsTotpCipherKey(built.env)
const db = await connectFromEnv({ entry: 'ops', env: built.env })
try {
  const userId = await db.asAuth({ lookup: { email: lower } }, async (tx) => {
    const found = await tx.query<{ id: string }>('SELECT id::text AS id FROM user_account WHERE lower(email) = $1', [lower])
    if (found.rows[0]) return found.rows[0].id
    const id = randomUUID()
    await tx.query('INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1::uuid, $2, $3, now())', [id, lower, name])
    return id
  })
  await db.asPlatform({ staffId: userId, reason: '在服务器终端建立第一位平台管理员' }, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('create-first-staff'))")
    const staff = await tx.query('SELECT 1 FROM staff_account WHERE NOT is_system')
    if (staff.rows.length) throw new Error('库里已经有员工账号，不再新建。')
    await tx.query("INSERT INTO staff_account (user_id, role, is_system) VALUES ($1::uuid, 'PLATFORM_ADMIN', false)", [userId])
  })
  const seed = randomBytes(20)
  await db.asAuth({ userId }, (tx) =>
    tx.query("INSERT INTO auth_factor (user_id, kind, label, secret_enc, verified_at) VALUES ($1::uuid, 'TOTP', 'first staff', $2, now())", [
      userId,
      encryptOpsTotpSeedBytes(seed, userId, cipherKey),
    ]),
  )
  const bits = [...seed].map((b) => b.toString(2).padStart(8, '0')).join('')
  const base32 = (bits.match(/.{5}/g) ?? []).map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[Number.parseInt(c, 2)]).join('')
  console.log(`已建立平台管理员 ${lower}。把下面这一行加进验证器应用（只显示这一次）：`)
  console.log(`otpauth://totp/waimao-ops:${encodeURIComponent(lower)}?secret=${base32}&issuer=waimao-ops`)
} finally {
  cipherKey.fill(0)
  await db.close()
}
