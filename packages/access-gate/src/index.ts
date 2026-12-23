/**
 * 测试服访问密码网关（DEPLOY-ACCESS-GATE-PAGE，所有者 2026-12-18 指示）。
 *
 * 测试服的商户后台（admin.）与运营台（ops.）在正式账号体系之外再加一道共用访问密码。
 * 以前由 nginx Basic Auth 弹浏览器原生对话框；现在改为应用内一张正常的网页：
 * - 未带凭证的页面请求 303 跳到 `/__access?next=<原路径>`；API 请求返回 401 JSON；
 * - 密码页是标准 <form method="post">，`autocomplete="current-password"`，可被浏览器记住；
 * - 密码正确后写 HttpOnly Cookie（值为以密码为密钥的 HMAC，不含密码本身），跳回原路径；
 *   换密码后旧 Cookie 自动失效；
 * - 未配置密码（本机开发、单测）时完全放行，行为与以前一致；
 * - `/api/health` 始终放行，部署脚本在本机探活不受影响。
 *
 * 只用 Web 标准 API（Request / Response / crypto.subtle），Next.js proxy 与 Node 测试里都能直接跑。
 */

export const ACCESS_GATE_PATH = '/__access'
export const ACCESS_GATE_COOKIE = 'waimao_access'

const COOKIE_MAX_AGE = 60 * 60 * 24 * 30
const TOKEN_CONTEXT = 'waimao-access-gate:v1'
const ALWAYS_PUBLIC = new Set(['/api/health'])

export interface AccessGateOptions {
  /** 共用访问密码；为空则网关关闭 */
  readonly password: string | undefined
  /** 页面上显示的应用名，例如“商户后台”“平台运营台”；可按语言分别给 */
  readonly appLabel: string | { readonly 'zh-CN': string; readonly en: string }
}

const encoder = new TextEncoder()

async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, encoder.encode(message)))
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Cookie 里存的凭证：以密码为密钥对固定上下文做 HMAC-SHA256，不可逆推出密码 */
export function accessGateToken(password: string): Promise<string> {
  return hmacHex(password, TOKEN_CONTEXT)
}

/** 定长比较，避免按字节提前返回泄漏时间差 */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie')
  if (!header) return undefined
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim()
  }
  return undefined
}

/** 只接受本站相对路径，其余一律回首页（防开放重定向） */
export function safeNextPath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return '/'
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/'
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return '/'
  }
  if (raw === ACCESS_GATE_PATH || raw.startsWith(`${ACCESS_GATE_PATH}?`)) return '/'
  return raw
}

/** 浏览器看到的站点源（经 nginx 反代时取 X-Forwarded-Proto / Host） */
function publicOrigin(request: Request): string {
  const url = new URL(request.url)
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host') || url.host
  return `${proto === 'https' || proto === 'http' ? proto : url.protocol.replace(':', '')}://${host}`
}

/**
 * The request URL as the browser sees it. Behind nginx, Next.js reports its own address (https://localhost:<port>) in
 * request.url, so same-origin checks and redirects have to use this instead.
 */
export function publicUrl(request: Request): URL {
  const { pathname, search } = new URL(request.url)
  return new URL(`${publicOrigin(request)}${pathname}${search}`)
}

/** Next.js proxy 要求 Location 是绝对地址（相对地址会在 NextURL 解析时报 Invalid URL） */
function redirect(request: Request, path: string, extraHeaders: Record<string, string> = {}): Response {
  const location = new URL(path, publicOrigin(request)).toString()
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', ...extraHeaders } })
}

function gateUrl(next: string, error = false): string {
  const qs = new URLSearchParams()
  if (error) qs.set('error', '1')
  qs.set('next', next)
  return `${ACCESS_GATE_PATH}?${qs.toString()}`
}

function isHttps(request: Request): boolean {
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (proto) return proto === 'https'
  return new URL(request.url).protocol === 'https:'
}

/** 提交来源必须是本站：有 Origin 头时要求与 Host 一致 */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin || origin === 'null') return origin !== 'null'
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? new URL(request.url).host
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

type Lang = 'zh-CN' | 'en'

function pickLang(request: Request): Lang {
  const al = (request.headers.get('accept-language') ?? '').toLowerCase()
  const first = al.split(',')[0]?.trim() ?? ''
  return first.startsWith('en') ? 'en' : 'zh-CN'
}

interface GateCopy {
  readonly title: string
  readonly lead: string
  readonly label: string
  readonly show: string
  readonly submit: string
  readonly error: string
  readonly hint: string
  readonly env: string
}

const COPY: Record<Lang, GateCopy> = {
  'zh-CN': {
    title: '输入访问密码',
    lead: '这是测试环境，进入前需要输入团队共用的访问密码。',
    label: '访问密码',
    show: '显示密码',
    submit: '进入',
    error: '访问密码不正确，请重新输入。',
    hint: '没有密码？请向项目负责人索取。进入后还需要用你自己的账号登录。',
    env: '测试环境',
  },
  en: {
    title: 'Access password',
    lead: 'This is a test environment. Enter the shared team access password to continue.',
    label: 'Access password',
    show: 'Show password',
    submit: 'Continue',
    error: 'Incorrect access password. Please try again.',
    hint: "Don't have it? Ask the project owner. You'll still sign in with your own account afterwards.",
    env: 'Test environment',
  },
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

/** 访问密码页（自带样式，不依赖应用的 CSS 构建；颜色取自 Tokens v2 Slate Daylight） */
export function renderAccessGatePage({ lang, appLabel, next, error }: { lang: Lang; appLabel: string; next: string; error: boolean }): string {
  const t = COPY[lang]
  const app = escapeHtml(appLabel)
  const errorId = 'password-error'
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(t.title)} · ${app}</title>
<style>
:root{--bg:#f8fafc;--card:#ffffff;--ink:#0f172a;--muted:#475569;--line:#e2e8f0;--brand:#4f46e5;--brand-strong:#4338ca;--danger:#b91c1c;--danger-bg:#fef2f2;--side:#090d16}
@media (prefers-color-scheme:dark){:root{--bg:#090d16;--card:#111827;--ink:#f1f5f9;--muted:#94a3b8;--line:#1f2937;--danger:#fca5a5;--danger-bg:#2a1215}}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{min-height:100dvh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--ink);font:14px/1.6 Inter,"Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif}
main{width:100%;max-width:400px}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:20px;font-weight:600;font-size:16px}
.mark{width:32px;height:32px;border-radius:8px;background:var(--brand);display:grid;place-items:center;color:#fff}
.mark svg{width:18px;height:18px}
.env{margin-left:auto;font-size:12px;font-weight:500;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 10px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px 24px;box-shadow:0 1px 2px rgb(15 23 42 / .06),0 8px 24px rgb(15 23 42 / .06)}
h1{margin:0 0 6px;font-size:20px;line-height:28px;font-weight:700}
.lead{margin:0 0 20px;color:var(--muted)}
label{display:block;font-weight:500;margin-bottom:6px}
.field{position:relative}
input[type=password],input[type=text]{width:100%;min-height:44px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}
input:focus-visible{outline:2px solid var(--brand);outline-offset:1px;border-color:var(--brand)}
input[aria-invalid=true]{border-color:var(--danger)}
.alert{display:flex;gap:8px;align-items:flex-start;margin:0 0 16px;padding:10px 12px;border-radius:8px;background:var(--danger-bg);color:var(--danger)}
.toggle{display:flex;align-items:center;gap:8px;margin:12px 0 20px;min-height:24px;color:var(--muted);font-weight:400}
.toggle input{width:18px;height:18px;margin:0;accent-color:var(--brand)}
button{width:100%;min-height:44px;border:0;border-radius:8px;background:var(--brand);color:#fff;font:inherit;font-weight:600;cursor:pointer;transition:background-color 150ms ease-out}
button:hover{background:var(--brand-strong)}
button:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.hint{margin:16px 0 0;font-size:12px;color:var(--muted)}
</style>
</head>
<body>
<main>
  <div class="brand"><span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span><span>${app}</span><span class="env">${escapeHtml(t.env)}</span></div>
  <div class="card">
    <h1>${escapeHtml(t.title)}</h1>
    <p class="lead">${escapeHtml(t.lead)}</p>
    ${error ? `<p class="alert" role="alert" id="${errorId}">${escapeHtml(t.error)}</p>` : ''}
    <form method="post" action="${ACCESS_GATE_PATH}">
      <input type="hidden" name="next" value="${escapeHtml(next)}">
      <input type="text" name="username" value="team" autocomplete="username" hidden aria-hidden="true" tabindex="-1">
      <label for="password">${escapeHtml(t.label)}</label>
      <div class="field">
        <input id="password" name="password" type="password" autocomplete="current-password" required autofocus enterkeyhint="go"${error ? ` aria-invalid="true" aria-describedby="${errorId}"` : ''}>
      </div>
      <label class="toggle"><input type="checkbox" id="show-password"> ${escapeHtml(t.show)}</label>
      <button type="submit">${escapeHtml(t.submit)}</button>
    </form>
    <p class="hint">${escapeHtml(t.hint)}</p>
  </div>
</main>
<script>
document.getElementById('show-password').addEventListener('change',function(e){document.getElementById('password').type=e.target.checked?'text':'password'})
</script>
</body>
</html>`
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'x-frame-options': 'DENY',
      'referrer-policy': 'same-origin',
    },
  })
}

/**
 * 在应用 proxy 里最先调用。返回 Response 时直接把它返回给浏览器；返回 null 表示放行，继续原有逻辑。
 */
export async function accessGate(request: Request, options: AccessGateOptions): Promise<Response | null> {
  const password = options.password?.trim()
  if (!password) return null

  const url = new URL(request.url)
  const { pathname } = url
  if (ALWAYS_PUBLIC.has(pathname)) return null

  const expected = await accessGateToken(password)

  if (pathname === ACCESS_GATE_PATH) {
    if (request.method === 'POST') {
      if (!sameOrigin(request)) return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } })
      let submitted = ''
      let next = '/'
      try {
        const form = await request.formData()
        submitted = String(form.get('password') ?? '')
        next = safeNextPath(form.get('next'))
      } catch {
        // 表单解析失败按密码错误处理
      }
      const ok = submitted.length > 0 && safeEqual(await accessGateToken(submitted), expected)
      if (!ok) {
        // 放慢暴力猜测
        await new Promise((r) => setTimeout(r, 400))
        return redirect(request, gateUrl(next, true))
      }
      const cookie = [
        `${ACCESS_GATE_COOKIE}=${expected}`,
        'Path=/',
        `Max-Age=${COOKIE_MAX_AGE}`,
        'HttpOnly',
        'SameSite=Lax',
        ...(isHttps(request) ? ['Secure'] : []),
      ].join('; ')
      return redirect(request, next, { 'set-cookie': cookie })
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, POST' } })
    }
    const lang = pickLang(request)
    const page = renderAccessGatePage({
      lang,
      appLabel: typeof options.appLabel === 'string' ? options.appLabel : options.appLabel[lang],
      next: safeNextPath(url.searchParams.get('next')),
      error: url.searchParams.get('error') === '1',
    })
    return htmlResponse(page)
  }

  const token = readCookie(request, ACCESS_GATE_COOKIE)
  if (token && safeEqual(token, expected)) return null

  if (pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ code: 'access_password_required', message: 'Test environment access password required' }), {
      status: 401,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  }
  return redirect(request, gateUrl(safeNextPath(`${pathname}${url.search}`)))
}
