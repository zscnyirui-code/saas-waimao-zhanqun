// @vitest-environment happy-dom
// W08：在真实 Next RSC 边界上只读取 HTML；不启动浏览器、不导航、不提交表单。
import { type ChildProcess, fork } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'

const site = process.cwd()
const host = '127.0.0.1'
const fixture = { pending: '/action/sample-confirm-only', expired: '/action/expired-sample-only' } as const
let directory: string
let child: ChildProcess
let port: number
let diagnosis = ''

beforeAll(async () => {
  // 独立 dist 与缓存，按白名单复制应用源码与配置；不带本机环境文件或任何凭据。
  // 与原站同层以原样复用启动环境矩阵和工作区依赖，让默认 Next 编译器按真实路径解析。
  directory = mkdtempSync(join(site, '..', 'www-w08-'))
  const app = directory
  for (const name of ['src', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'next-env.d.ts']) {
    cpSync(join(site, name), join(app, name), { recursive: true })
  }
  symlinkSync(join(site, 'node_modules'), join(app, 'node_modules'), 'junction')

  // Next 开发进程的版本探测也不应访问外网。只接收两条固定的本地合成 GET。
  const runner = join(app, 'render.cjs')
  writeFileSync(
    runner,
    `
    globalThis.fetch = async () => { throw new Error('Offline render') }
    const next = require('next')
    const paths = ${JSON.stringify(Object.values(fixture))}
    const host = '127.0.0.1'
    let render
    const server = require('node:http').createServer((req, res) => {
      if (req.method !== 'GET' || !paths.includes(req.url) || !render) return res.writeHead(404).end()
      return render(req, res)
    })
    process.on('disconnect', () => process.exit(0))
    server.listen(0, host, async () => {
      const port = server.address().port
      const app = next({ dev: true, hostname: host, port, dir: process.cwd() })
      await app.prepare()
      render = app.getRequestHandler()
      process.send(port)
    })
  `,
  )
  child = fork(runner, [], {
    cwd: app,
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
  let errors = ''
  child.stderr?.setEncoding('utf8').on('data', (chunk) => {
    errors = (errors + chunk).slice(-1200)
    if (!diagnosis)
      diagnosis =
        String(chunk)
          .split('\n')
          .find((line) => /Error:|resolveActionLinkState|Module not found|Failed to|Cannot find/i.test(line))
          ?.trim()
          .slice(0, 250) ?? ''
  })
  port = await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', () => reject(new Error('Next exited before rendering: ' + errors)))
    child.once('message', (value) => {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) reject(new Error('Invalid loopback port'))
      else resolve(value)
    })
  })
}, 90000)

afterAll(async () => {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'exit')
    child.kill()
    await stopped
  }
  if (directory) rmSync(directory, { recursive: true, force: true })
}, 15000)

async function readPage(path: (typeof fixture)[keyof typeof fixture], locale: string) {
  // node:http 不跟随重定向，也不加载页面中的任何资源。
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get({ host, port, path, headers: { Cookie: 'www_locale=' + locale, Accept: 'text/html' }, signal: AbortSignal.timeout(90000) }, resolve).on('error', reject)
  })
  let html = ''
  for await (const chunk of response.setEncoding('utf8')) html += chunk
  expect(response.statusCode, diagnosis || 'Next route status').toBe(200)
  expect(response.headers['content-type']).toMatch(/^text\/html/i)
  expect(html.match(/<html\b[^>]*\blang="([^"]+)"/)?.[1]).toBe(locale)
  // Flight 包、错误页和脚本中的字典不能当成已渲染正文；页眉语言选择器另有提交按钮。
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').match(/<main\b[^>]*>[\s\S]*?<\/main>/i)?.[0]
  const template = document.createElement('template')
  template.innerHTML = markup ?? ''
  const main = template.content.querySelector('main#main')
  if (!main) throw new Error('Missing server-rendered W08 main')
  return main
}

for (const [locale, messages] of [
  ['zh-CN', zhCN],
  ['en', en],
] as const) {
  const t = messages.pages.actionConfirm
  it(locale + '：待确认仅显示动作摘要与显式确认入口，GET 不产生回执', async () => {
    const main = await readPage(fixture.pending, locale)
    expect(main.querySelector('h1')?.textContent).toBe(t.title)
    expect(main.textContent).toContain(t.badgeValid)
    expect(main.textContent).toContain(t.subtitle)
    expect(main.textContent).toContain(t.boundaryValue)
    expect(main.querySelector('form[method="post"] button[type="submit"]')?.textContent).toBe(t.confirmButton)
    expect(main.textContent).not.toContain(t.executedReceiptValue)
    expect(main.textContent).not.toContain(t.pendingIntegrationNotice)
  }, 100000)
  it(locale + '：已失效的短链保留说明和返回入口，不出现确认表单或执行回执', async () => {
    const main = await readPage(fixture.expired, locale)
    expect(main.querySelector('h1')?.textContent).toBe(t.expiredHeading)
    expect(main.textContent).toContain(t.badgeExpired)
    expect(main.textContent).toContain(t.expiredBody)
    expect(main.querySelector('a[href="/"]')?.textContent).toBe(t.goHome)
    expect(main.querySelector('form,button[type="submit"]')).toBeNull()
    expect(main.textContent).not.toContain(t.executedReceiptValue)
  }, 100000)
}
