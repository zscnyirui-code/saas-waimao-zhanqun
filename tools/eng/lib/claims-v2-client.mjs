const TOKEN = /^[A-Za-z0-9_-]{43}$/
const operations = { claim: 'acquire', renew: 'renew', release: 'release', availability: 'availability' }
const codes = new Set(['unauthorized', 'claimed_elsewhere', 'not_current', 'invalid_request', 'claims_unavailable'])
const noService = () => ({ ok: false, code: 'claims_unavailable' })

export async function privateClaimCommand(args, env = process.env) {
  const [name, taskId, version, ...extra] = args
  const operation = Object.hasOwn(operations, name) ? operations[name] : null
  const versioned = operation === 'renew' || operation === 'release'
  if (!operation || !taskId || extra.length || versioned !== (version !== undefined)) return { ok: false, code: 'invalid_request' }
  try {
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') return noService()
    const endpoint = new URL(env.ENG_CLAIM_URL)
    if (endpoint.protocol !== 'https:' || endpoint.pathname !== '/v1/claim' || endpoint.username ||
      endpoint.password || endpoint.search || endpoint.hash || !TOKEN.test(env.ENG_CLAIM_TOKEN ?? '')) return noService()
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.ENG_CLAIM_TOKEN}` },
      body: JSON.stringify({ operation, taskId, ...(versioned ? { version } : {}) }),
    })
    const result = await response.json()
    if (!response.ok && result?.ok === false && codes.has(result.code)) return { ok: false, code: result.code }
    if (!response.ok || result?.ok !== true) return noService()
    if (operation === 'availability' && typeof result.available === 'boolean') return { ok: true, available: result.available }
    if (operation === 'release') return { ok: true }
    if ((operation === 'acquire' || operation === 'renew') && typeof result.version === 'string' &&
      /^[a-f0-9-]{36}$/.test(result.version) && Number.isSafeInteger(result.expiresAtMs) && result.expiresAtMs > 0)
      return { ok: true, version: result.version, expiresAtMs: result.expiresAtMs }
    return noService()
  } catch {
    return noService()
  }
}
