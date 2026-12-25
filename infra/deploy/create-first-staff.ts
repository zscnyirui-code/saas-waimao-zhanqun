// 空库上没有任何员工能登录运营台（价目表、汇率都得在运营台发布）。在服务器终端跑一次，建第一位平台管理员：
//   DATABASE_URL=<app_login_ops 连接串> OPS_SESSION_SECRET=<与运营台同一个值> APP_PROFILE=<与运营台相同> \
//     node infra/deploy/create-first-staff.ts <邮箱> <姓名>
// 验证器密钥只打印这一次。库里已有员工时拒绝（之后的员工在运营台里管理）。
import { randomBytes, randomUUID } from 'node:crypto'
import { connectFromEnv } from '../../packages/db/src/index.ts'
import { encryptOpsTotpSeedBytes, resolveOpsTotpCipherKey } from '../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

const [email = '', name = ''] = process.argv.slice(2).map((v) => v.trim())
if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || !name) {
  console.error('用法：node infra/deploy/create-first-staff.ts <邮箱> <姓名>')
  process.exit(2)
}
const lower = email.toLowerCase()
const cipherKey = resolveOpsTotpCipherKey()
const db = await connectFromEnv({ entry: 'ops' })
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
