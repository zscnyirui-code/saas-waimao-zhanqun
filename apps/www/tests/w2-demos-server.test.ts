// The demos over real HTTP. next.config.ts gives every address a strict policy and the demos need a looser one for framing by
// www itself: only the answer of a running server shows which header wins, and that an unknown demo is a 404 in its status.
import { type ChildProcess, fork } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { type IncomingMessage, request } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const RUNNER = `
globalThis.fetch = async () => { throw new Error('Offline test isolation') }
const next = require('next')
const http = require('node:http')
let handle = null
const server = http.createServer((req, res) => (handle ? handle(req, res) : res.writeHead(503).end()))
process.on('disconnect', () => process.exit(0))
server.listen(0, '${HOST}', async () => {
  const port = server.address().port
  const app = next({ dev: true, hostname: '${HOST}', port, dir: process.cwd() })
  await app.prepare()
  handle = app.getRequestHandler()
  process.send(port)
})
`

describe('the demos on a running server', () => {
  let dir = ''
  let child: ChildProcess | undefined
  let port = 0
  let log = ''

  beforeAll(async () => {
    dir = mkdtempSync(join(APP, '..', 'www-w2-demos-'))
    for (const name of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'next-env.d.ts']) {
      cpSync(join(APP, name), join(dir, name), { recursive: true })
    }
    symlinkSync(join(APP, 'node_modules'), join(dir, 'node_modules'), 'junction')
    writeFileSync(join(dir, 'run.cjs'), RUNNER)
    child = fork(join(dir, 'run.cjs'), [], {
      cwd: dir,
      execArgv: [],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'development',
        APP_PROFILE: 'local',
        ADAPTER_MODE: 'sandbox',
        NEXT_TELEMETRY_DISABLED: '1',
        CI: '1',
        ADMIN_URL: 'https://admin.example.invalid',
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      log = (log + chunk).slice(-1600)
    })
    port = await new Promise<number>((done, fail) => {
      child?.once('error', fail)
      child?.once('exit', () => fail(new Error(`the server stopped: ${log}`)))
      child?.once('message', (msg) => done(Number(msg)))
    })
  }, 90_000)
  afterAll(async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const gone = once(child, 'exit')
      child.kill()
      await gone
    }
    if (dir) {
      unlinkSync(join(dir, 'node_modules'))
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  async function ask(path: string, method = 'GET') {
    const res = await new Promise<IncomingMessage>((done, fail) => {
      const req = request(
        {
          host: HOST,
          port,
          path,
          method,
          headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36', cookie: 'www_locale=en', accept: 'text/html' },
          signal: AbortSignal.timeout(80_000),
        },
        done,
      )
      req.on('error', fail)
      req.end(method === 'POST' ? 'email=a%40example.test' : undefined)
    })
    let body = ''
    for await (const chunk of res.setEncoding('utf8')) body += chunk
    return { status: res.statusCode, headers: res.headers, body, csp: String(res.headers['content-security-policy'] ?? '') }
  }

  it('unknown demos and unknown pages of a demo answer 404 in the status itself', async () => {
    for (const path of [
      '/templates/demo21',
      '/templates/demo0',
      '/templates/demo01',
      '/templates/demo21/site',
      '/templates/lighting/site',
      '/templates/demo1/site/nothing',
    ]) {
      const res = await ask(path)
      expect(res.status, path).toBe(404)
      expect(res.headers['x-robots-tag'], path).toMatch(/noindex/)
    }
  }, 90_000)

  it('the page of a demo may frame www itself and nobody else, and nobody may frame it', async () => {
    const res = await ask('/templates/demo1')
    expect(res.status).toBe(200)
    expect(res.body).toMatch(/<iframe[^>]*src="\/templates\/demo1\/site/)
    expect(res.csp).toMatch(/frame-src 'self'(?:;|$)/)
    expect(res.csp).toContain("frame-ancestors 'none'")
    expect(res.body).toMatch(/<meta name="robots" content="noindex/)
  }, 90_000)

  it('the demo itself opens inside www only and can send nothing: one policy, the right one', async () => {
    const res = await ask('/templates/demo1/site')
    expect(res.status).toBe(200)
    expect(res.csp).toContain("frame-ancestors 'self'")
    // two policies would both count, and the strict one forbids the frame
    expect(res.csp).not.toContain("frame-ancestors 'none'")
    expect(String(res.headers['x-frame-options'] ?? 'SAMEORIGIN')).toBe('SAMEORIGIN')
    expect(res.csp).toContain("form-action 'none'")
    expect(res.csp).toContain("connect-src 'none'")
    expect(res.headers['x-robots-tag']).toMatch(/noindex/)
    expect(res.headers['set-cookie']).toBeUndefined()
    const style = /<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/.exec(res.body)?.[1] as string
    const css = await ask(style)
    expect(css.status).toBe(200)
    expect(css.headers['content-type']).toMatch(/^text\/css/)
  }, 90_000)

  it('refuses what is posted to a demo', async () => {
    expect((await ask('/templates/demo1/site', 'POST')).status).toBe(405)
    expect((await ask('/templates/demo1/site/contact', 'POST')).status).toBe(405)
  }, 90_000)

  it('leaves the policy of every other page as strict as it was', async () => {
    for (const path of ['/templates', '/templates/lighting', '/']) {
      const res = await ask(path)
      expect(res.status, path).toBe(200)
      for (const part of ["frame-src 'none'", "frame-ancestors 'none'", "form-action 'self'"]) expect(res.csp, path).toContain(part)
      expect(res.headers['x-frame-options'], path).toBe('DENY')
      expect(res.headers['x-robots-tag'], path).toBeUndefined()
    }
  }, 90_000)
})
