// 在本地算出 PostgreSQL 的 SCRAM-SHA-256 口令摘要（RFC 5802 / RFC 7677）。
// 设置登录角色的口令时把摘要发给服务器，明文口令不进 SQL，也就不会进服务端日志和 pg_stat_activity。
// 迁移脚本的口令档位（哪些登录角色设口令、本机档位只能连本机库）也在这里。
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

/**
 * 角色名只允许小写字母、数字、下划线：这里要把它拼进 SQL。
 * login 为真时同时恢复登录资格（ALTER ROLE … LOGIN PASSWORD …）：以前按线上档位跑过、被设成 NOLOGIN 的也能恢复。
 */
export function alterRolePasswordSql(role: string, password: string, opts: { login?: boolean } = {}): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error(`角色名不合法：${role}`)
  return `ALTER ROLE ${role}${opts.login ? ' LOGIN' : ''} PASSWORD '${scramVerifier(password)}'`
}

/** 各登录角色的口令从这些环境变量来；没设的不动 */
export const LOGIN_PASSWORD_ENV: Readonly<Record<string, string>> = {
  app_login: 'PG_APP_PASSWORD',
  app_login_edge: 'PG_EDGE_PASSWORD',
  app_login_admin: 'PG_ADMIN_PASSWORD',
  app_login_ops: 'PG_OPS_PASSWORD',
  app_login_worker: 'PG_WORKER_PASSWORD',
}

export interface LoginPasswordPlan {
  /** 要设口令的登录角色与口令（发给服务器时转成 SCRAM 摘要） */
  set: [role: string, password: string][]
  /** set 里设口令的同时要恢复 LOGIN 的角色：本机档位下的 app_login（以前按线上档位跑过、被设成 NOLOGIN 的也能恢复） */
  login: string[]
  /** 要禁止登录的角色：不是本机档位时，全功能的 app_login 一律 NOLOGIN */
  disable: string[]
}

/** 本机档位认的主机名：回环地址。另外，以 / 开头的主机是 Unix 套接字所在的目录，同样算本机 */
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1'])

/** 剥离单个主机标记的外层方括号（[...]) 与可选的 :port 后缀，同时保留 IPv6（如 ::1）与 Unix 套接字路径（以 / 开头） */
function normalizeHostToken(raw: string): string {
  const h = raw.trim()
  if (!h || h.startsWith('/')) return h
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(h)
  if (bracketed) return bracketed[1] as string
  const hostPort = /^([^:]+):\d+$/.exec(h)
  if (hostPort) return hostPort[1] as string
  return h.replace(/^\[(.*)\]$/, '$1')
}

/**
 * 连接串最终连向的主机，按 node-postgres（pg-connection-string）的规则解析：URL 的 ?host= 参数优先（含重复 ?host=），
 * 其次是 URL 里的主机名（%2F 编码的路径就是 Unix 套接字目录）；都没写时 node-postgres 取 PGHOST，再没有就是 localhost。
 * 整串以 / 开头的是套接字目录。libpq 的多主机写法（逗号分隔）拆开逐个返回。认不出的写法返回 null。
 */
export function connectionHosts(url: string, env: Readonly<Record<string, string | undefined>> = {}): string[] | null {
  if (url.startsWith('/')) return [url.split(' ')[0] as string]
  let u: URL
  let noHost = false
  try {
    u = new URL(url)
  } catch {
    // postgres://user@/db?host=… 这种主机为空的写法 WHATWG URL 不认，node-postgres 也是先补一个占位主机再解析
    try {
      u = new URL(url.replace('@/', '@___DUMMY___/'))
      noHost = true
    } catch {
      return null
    }
  }
  if (u.protocol === 'socket:') return [decodeURI(u.pathname)]
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return null
  const queryHosts = u.searchParams
    .getAll('host')
    .map((h) => h.trim())
    .filter(Boolean)
  let rawHosts: string[]
  if (queryHosts.length > 0) {
    rawHosts = queryHosts
  } else {
    let host = ''
    if (!noHost) {
      try {
        host = decodeURIComponent(u.hostname)
      } catch {
        return null
      }
    }
    if (!host) host = env.PGHOST || 'localhost'
    rawHosts = [host]
  }
  return rawHosts
    .flatMap((part) => part.split(','))
    .map(normalizeHostToken)
    .filter(Boolean)
}

/** 是不是本机：localhost、127.0.0.1、::1，或 Unix 套接字目录（以 / 开头） */
export const isLocalHost = (host: string): boolean => host.startsWith('/') || LOCAL_HOSTNAMES.has(host.toLowerCase())

/**
 * 本机档位（APP_PROFILE=local）会给全功能的 app_login 设口令并把它从 NOLOGIN 改回 LOGIN；误带到别的库上，就会在那里重新打开
 * 能切到三个行级安全角色的登录角色。所以本机档位只认本机的连接目标。返回拒绝的原因，没问题时返回 null。
 * 报错里只写主机，不写连接串本身（里面可能有口令）。
 */
export function localProfileTargetProblem(url: string, env: Readonly<Record<string, string | undefined>> = {}): string | null {
  if (env.APP_PROFILE !== 'local') return null
  const hosts = connectionHosts(url, env)
  if (!hosts || hosts.length === 0) {
    return '本机档位只能用于本机数据库：APP_PROFILE=local 时认不出连接串连向哪台主机（只认 postgres:// 或 postgresql:// 的 URL 写法，或 Unix 套接字目录）'
  }
  const remote = hosts.filter((h) => !isLocalHost(h))
  if (remote.length === 0) return null
  return `本机档位只能用于本机数据库：APP_PROFILE=local 会给全功能的 app_login 设口令并恢复登录，连接串连向的主机却是 ${remote.join('、')}（本机档位只认 localhost、127.0.0.1、::1 与 Unix 套接字）。连别的库请去掉 APP_PROFILE=local`
}

/**
 * 迁移之后要对登录角色做什么。app_login 能切到全部三个行级安全角色，只给本机开发和测试用：
 * 只有显式写了 APP_PROFILE=local 才给它设口令（并恢复 LOGIN）；没写或写了别的都按线上处理——拒绝设口令，并禁止它登录。
 * 迁移脚本在应用迁移之前就调用它：口令档位不对时先失败，库一点不动。本机档位只能连本机的库，由 localProfileTargetProblem 把关。
 */
export function planLoginPasswords(env: Readonly<Record<string, string | undefined>>): LoginPasswordPlan {
  const local = env.APP_PROFILE === 'local'
  const set: [string, string][] = []
  for (const [role, name] of Object.entries(LOGIN_PASSWORD_ENV)) {
    const pw = env[name]
    if (!pw) continue
    if (role === 'app_login' && !local) {
      throw new Error(
        `APP_PROFILE=${env.APP_PROFILE ?? '（未设置）'} 时不能给 app_login 设口令（它只给本机开发和测试用，本机请显式设 APP_PROFILE=local）；请去掉 ${name}`,
      )
    }
    set.push([role, pw])
  }
  return { set, login: set.some(([role]) => role === 'app_login') ? ['app_login'] : [], disable: local ? [] : ['app_login'] }
}
