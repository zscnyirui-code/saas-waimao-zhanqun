// 在本地算出 PostgreSQL 的 SCRAM-SHA-256 口令摘要（RFC 5802 / RFC 7677）。
// 设置登录角色的口令时把摘要发给服务器，明文口令不进 SQL，也就不会进服务端日志和 pg_stat_activity。
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'

const ITERATIONS = 4096

export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations: number = ITERATIONS): string {
  if (password.length === 0) throw new Error('口令不能为空')
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256')
  const clientKey = createHmac('sha256', salted).update('Client Key').digest()
  const storedKey = createHash('sha256').update(clientKey).digest()
  const serverKey = createHmac('sha256', salted).update('Server Key').digest()
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`
}

/** 库里存的摘要是不是这个口令算出来的（用摘要自带的盐和轮数重算一遍） */
export function scramMatches(verifier: string | null | undefined, password: string): boolean {
  const m = /^SCRAM-SHA-256\$(\d+):([A-Za-z0-9+/=]+)\$/.exec(verifier ?? '')
  if (!m) return false
  return scramVerifier(password, Buffer.from(m[2] as string, 'base64'), Number(m[1])) === verifier
}

/** 角色名只允许小写字母、数字、下划线：这里要把它拼进 SQL */
export function alterRolePasswordSql(role: string, password: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error(`角色名不合法：${role}`)
  return `ALTER ROLE ${role} PASSWORD '${scramVerifier(password)}'`
}
