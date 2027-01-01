// The address of a demo is not passed on to anybody. next.config.ts gives every address a Referrer-Policy and the route gives its
// own: only the answer of a running server shows which one arrives.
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

describe('what a running server tells the next site about the page a visitor came from', () => {
  let dir = ''
  let child: ChildProcess | undefined
  let port = 0
  let log = ''

  beforeAll(async () => {
    dir = mkdtempSync(join(APP, '..', 'www-w2-demos-review-'))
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

  async function referrerPolicyOf(path: string) {
    const res = await new Promise<IncomingMessage>((done, fail) => {
      const req = request(
        {
          host: HOST,
          port,
          path,
          headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36', cookie: 'www_locale=en', accept: 'text/html' },
          signal: AbortSignal.timeout(80_000),
        },
        done,
      )
      req.on('error', fail)
      req.end()
    })
    res.resume()
    return { status: res.statusCode, policy: res.headers['referrer-policy'] }
  }

  it('nothing, from a demo: its pages, its files and its errors', async () => {
    for (const [path, status] of [
      ['/templates/demo1/site', 200],
      ['/templates/demo20/site/zh-CN/contact', 200],
      ['/templates/demo1/site/robots.txt', 200],
      ['/templates/demo1/site/nothing', 404],
    ] as const) {
      expect(await referrerPolicyOf(path), path).toEqual({ status, policy: 'no-referrer' })
    }
  }, 90_000)

  it('the same as ever, from every other page, the page around a demo included', async () => {
    for (const path of ['/', '/templates', '/templates/lighting', '/templates/demo1']) {
      expect(await referrerPolicyOf(path), path).toEqual({ status: 200, policy: 'strict-origin-when-cross-origin' })
    }
  }, 90_000)
})
