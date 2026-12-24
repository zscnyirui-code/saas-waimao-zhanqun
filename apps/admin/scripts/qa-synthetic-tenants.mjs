#!/usr/bin/env node
// Prepares the synthetic QA workspaces used for retests: owner A, owner B, and a SALES member S inside A.
//
//   QA_BASE_URL=https://admin.residential-agent.com QA_GATE_PASSWORD=... node apps/admin/scripts/qa-synthetic-tenants.mjs <output directory>
//
// It is an ordinary client of the admin site: real signup, real one-time codes, real invitation. It touches no database and
// makes no session of its own. One-time codes are readable only because the team password was entered at /__access, exactly as
// for a person; without that password, or outside the test profile, the server shows no code and this script stops.
// Safe to run again: it opens the same three workspaces with fresh sessions.
//
// Output: A.json, B.json and S.json in Playwright's storageState format. They are live sessions: keep them out of the repository.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LANG = { 'Accept-Language': 'en' }
const JSON_TYPE = { 'Content-Type': 'application/json' }
const WORKSPACES = { A: 'qa-synthetic-a', B: 'qa-synthetic-b', S: 'qa-synthetic-s' }
const emailOf = (key) => `${WORKSPACES[key]}@example.com`

function stop(message) {
  console.error(message)
  process.exit(1)
}

const base = (process.env.QA_BASE_URL || '').replace(/\/+$/, '')
const password = process.env.QA_GATE_PASSWORD || ''
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : ''
if (!base || !password || !outDir) stop('Set QA_BASE_URL and QA_GATE_PASSWORD, and pass an output directory.')
if (!base.startsWith('https://') && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) stop('QA_BASE_URL must use https, except on this machine.')
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
if (outDir === repoRoot || outDir.startsWith(repoRoot + path.sep)) stop('The output directory must be outside the repository: the files are live sessions.')

/** A browser-like client that keeps its own cookies */
class Client {
  cookies = new Map()

  async request(pathname, init = {}) {
    const res = await fetch(base + pathname, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      ...init,
      headers: { ...LANG, Origin: base, Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...init.headers },
    })
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0]
      const at = pair.indexOf('=')
      const value = pair.slice(at + 1)
      if (value) this.cookies.set(pair.slice(0, at), value)
      else this.cookies.delete(pair.slice(0, at))
    }
    return res
  }

  post(pathname, body) {
    return this.request(pathname, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) })
  }

  async passGate() {
    const res = await this.request('/__access', { method: 'POST', body: new URLSearchParams({ password, next: '/login' }) })
    if (res.status !== 303) stop(`The team password was not accepted (${res.status}).`)
  }

  storageState() {
    const { hostname, protocol } = new URL(base)
    return {
      cookies: [...this.cookies].map(([name, value]) => ({
        name,
        value,
        domain: hostname,
        path: '/',
        expires: -1,
        httpOnly: true,
        secure: protocol === 'https:',
        sameSite: 'Lax',
      })),
      origins: [],
    }
  }
}

/** Signs up. On a later run the same signup, again proven by a one-time code, opens the workspace its owner already has. */
async function open(key) {
  const client = new Client()
  await client.passGate()
  const email = emailOf(key)
  const issued = await (await client.post('/api/signup/email-code', { email })).json()
  if (!issued.devCode) stop(`No signup code was shown for ${email} (${issued.code ?? 'is the team password right?'}).`)
  const res = await client.post('/api/signup/complete', {
    email,
    challengeId: issued.challengeId,
    code: issued.devCode,
    workspaceName: `QA synthetic ${key}`,
    workspaceSlug: WORKSPACES[key],
    acceptedLegalVersions: issued.legalDocs.map(({ kind, version }) => ({ kind, version })),
  })
  if (res.status !== 200) {
    const { code } = await res.json()
    stop(`Signup of ${email} failed: ${code} (${res.status}).`)
  }
  return client
}

/** Puts S into workspace A through a real invitation, unless an earlier run already did, and leaves A as the open workspace */
async function joinAsSales(owner, member) {
  const workspaces = async () => (await (await member.request('/api/auth/orgs')).json()).organizations ?? []
  const inA = (list) => list.find((w) => w.slug === WORKSPACES.A && w.role.toUpperCase() === 'SALES')
  let target = inA(await workspaces())
  if (!target) {
    const invited = await owner.post('/api/members/invites', { email: emailOf('S'), role: 'SALES' })
    const { inviteUrl, code } = await invited.json()
    if (!inviteUrl) stop(`The invitation for S was refused: ${code ?? invited.status}. Withdraw a pending one on /settings/members and run again.`)
    const accepted = await member.post(`/api/invites/${inviteUrl.split('/').at(-1)}/accept`, {})
    if (accepted.status !== 200) stop(`S could not accept the invitation (${accepted.status}).`)
    target = inA(await workspaces())
  }
  if (!target) stop('S is not a SALES member of workspace A.')
  const opened = await member.post('/api/auth/switch-org', { targetOrgCode: target.orgCode })
  if (opened.status !== 200) stop(`S could not open workspace A (${opened.status}).`)
}

const [a, b, s] = await Promise.all(['A', 'B', 'S'].map(open))
await joinAsSales(a, s)

fs.mkdirSync(outDir, { recursive: true, mode: 0o700 })
for (const [key, client] of Object.entries({ A: a, B: b, S: s })) {
  const file = path.join(outDir, `${key}.json`)
  fs.rmSync(file, { force: true })
  fs.writeFileSync(file, JSON.stringify(client.storageState()), { mode: 0o600 })
  console.log(`${key}: ${emailOf(key)}${key === 'S' ? ', SALES in workspace A' : `, workspace ${WORKSPACES[key]}`}`)
}
console.log(
  `Sessions written to ${outDir}. Sandbox payments need payment_sandbox_enabled: true and payment_sandbox_workspaces: ["${WORKSPACES.A}"] in the server's secrets.json.`,
)
