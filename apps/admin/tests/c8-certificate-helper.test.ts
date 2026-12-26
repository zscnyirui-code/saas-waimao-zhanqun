// C8-02 / C8-08: the root certificate helper with a fake nginx and certbot in a temporary directory (no external requests).
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createTlsCertificateHelper, type TlsCertificateHelper } from '../../../packages/adapters/src/tls-certificate-helper.ts'

const SCRIPT = new URL('../../../infra/deploy/waimao-cert.cjs', import.meta.url).pathname
const helperScript = createRequire(import.meta.url)(SCRIPT) as {
  run(argv: string[], config: Record<string, unknown>): { ok: boolean; reason?: string }
  allowedHostname(value: string): boolean
}

const A = 'www.alpha-cert.com'
const B = 'www.beta-cert.com'

describe('C8 root certificate helper', () => {
  let root = ''
  let helper: TlsCertificateHelper
  let config: Record<string, unknown>
  let validTo = ''
  const at = (name: string) => path.join(root, name)
  const conf = (host: string) => path.join(at('conf'), `waimao-cert-${host}.conf`)
  const commands = async () => (await readFile(at('log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
  const mode = (value: string) => writeFile(at('control'), value)

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'c8-helper-'))
    for (const name of ['conf', 'live', 'webroot']) await mkdir(at(name))
    // A throwaway self-signed certificate with 10 days left, so the helper reports a real expiry date
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '10', '-subj', '/CN=test', '-keyout', at('key.pem'), '-out', at('cert.pem')],
      { stdio: 'ignore' },
    )
    validTo = new Date(new X509Certificate(await readFile(at('cert.pem'), 'utf8')).validTo).toISOString()
    // Fake nginx and certbot: they only read the control file, write into the temporary directories and log
    await writeFile(
      at('fake.cjs'),
      `const fs = require('node:fs'), path = require('node:path')
const [tool, ...args] = process.argv.slice(2)
const mode = fs.readFileSync(${JSON.stringify(at('control'))}, 'utf8')
fs.appendFileSync(${JSON.stringify(at('log'))}, [tool, ...args].join(' ') + '\\n')
const files = fs.readdirSync(${JSON.stringify(at('conf'))})
if (tool === 'nginx' && mode === 'nginx-broken' && files.some((f) => fs.readFileSync(path.join(${JSON.stringify(at('conf'))}, f), 'utf8').includes('beta'))) process.exit(1)
if (tool === 'certbot' && args[0] === 'certonly') {
  if (mode === 'challenge-fails') { console.error('Some challenges have failed.'); process.exit(1) }
  const dir = path.join(${JSON.stringify(at('live'))}, args[args.indexOf('--cert-name') + 1])
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(${JSON.stringify(at('cert.pem'))}, path.join(dir, 'fullchain.pem'))
}
if (tool === 'certbot' && args[0] === 'delete') fs.rmSync(path.join(${JSON.stringify(at('live'))}, args[args.indexOf('--cert-name') + 1]), { recursive: true, force: true })
`,
    )
    const fake = (tool: string) => [process.execPath, at('fake.cjs'), tool]
    config = {
      nginx: fake('nginx'),
      reload: fake('reload'),
      certbot: fake('certbot'),
      confDir: at('conf'),
      liveDir: at('live'),
      webroot: at('webroot'),
      lockFile: at('lock'),
      upstream: 'http://127.0.0.1:3400',
    }
    await writeFile(
      at('helper.cjs'),
      `const { run } = require(${JSON.stringify(SCRIPT)})
console.log(JSON.stringify(run(process.argv.slice(2), ${JSON.stringify(config)})))
`,
    )
    helper = createTlsCertificateHelper([process.execPath, at('helper.cjs')])
    await mode('ok')
  }, 60_000)

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('writes the TLS site and reports the real expiry date', async () => {
    expect(await helper.issue(A)).toEqual({ ok: true, notAfter: validTo })
    const site = await readFile(conf(A), 'utf8')
    expect(site).toContain(`server_name ${A};`)
    expect(site).toContain('listen 443 ssl;')
    expect(site).toContain('/.well-known/acme-challenge/')
    expect((await commands()).some((c) => c.startsWith('certbot certonly') && c.includes(`-d ${A}`))).toBe(true)
  })

  it('restores nginx on a failed challenge or a broken test and names whose problem it is', async () => {
    const before = await readFile(conf(A), 'utf8')
    await mode('challenge-fails')
    expect(await helper.issue(B)).toMatchObject({ ok: false, reason: 'CERTIFICATE_FAILED' })
    await mode('nginx-broken')
    expect(await helper.issue(B)).toMatchObject({ ok: false, reason: 'SERVER_CONFIG' })
    expect(await readdir(at('conf'))).toEqual([`waimao-cert-${A}.conf`])
    expect(await readFile(conf(A), 'utf8')).toBe(before)
    await mode('ok')
  })

  it('a write cut short by the caller file size limit leaves the live site as it was', async () => {
    await mode('ok')
    const issue = `process.stdout.write(JSON.stringify(require(${JSON.stringify(SCRIPT)}).run(['issue', ${JSON.stringify(A)}], ${JSON.stringify(config)})))`
    expect(JSON.parse(execFileSync(process.execPath, ['-e', issue], { encoding: 'utf8' })).ok).toBe(true)
    const live = await readFile(conf(A), 'utf8')
    expect(live.length).toBeGreaterThan(1024)
    await rm(at('log'), { force: true })
    const limited = execFileSync('bash', ['-c', 'ulimit -f 1; exec "$0" -e "$1"', process.execPath, issue], { encoding: 'utf8' })
    expect(JSON.parse(limited)).toMatchObject({ ok: false, reason: 'SERVER_CONFIG' })
    expect(await readFile(conf(A), 'utf8')).toBe(live)
  })

  it('removes the nginx site and the certificate', async () => {
    expect(await helper.remove(A)).toEqual({ ok: true })
    expect(existsSync(conf(A))).toBe(false)
    expect(existsSync(path.join(at('live'), `waimao-${A}`))).toBe(false)
  })

  it('the root helper refuses anything but issue and remove of a plain merchant hostname, one at a time', async () => {
    for (const bad of [
      'residential-agent.com',
      'admin.residential-agent.com',
      'localhost',
      'a.local',
      '10.0.0.1',
      'WWW.Example.com',
      'a.com;rm -rf /',
      'a.com\nserver{',
      '../../etc/x.com',
      'a.com/..',
      '*.shop.com',
      '$(id).com',
      '-a.com',
      'a..com',
      `${'a.'.repeat(120)}com`,
    ]) {
      expect(helperScript.allowedHostname(bad), bad).toBe(false)
      expect(helperScript.run(['issue', bad], config)).toEqual({ ok: false, reason: 'INVALID_HOSTNAME' })
    }
    expect(helperScript.run(['renew', 'www.shop.com'], config)).toEqual({ ok: false, reason: 'USAGE' })
    expect(helperScript.run(['issue', 'www.shop.com', 'extra'], config)).toEqual({ ok: false, reason: 'USAGE' })
    await writeFile(path.join(root, 'lock'), String(process.pid))
    expect(helperScript.run(['issue', 'www.shop.com'], config)).toEqual({ ok: false, reason: 'BUSY' })
    await rm(path.join(root, 'lock'))
  })
})

describe('C8 installer: nginx server name bucket size', () => {
  const HASH = new URL('../../../infra/deploy/nginx-hash-bucket.sh', import.meta.url).pathname
  let dir = ''
  const file = (name: string) => path.join(dir, name)
  const run = () =>
    execFileSync('bash', [HASH], {
      env: { ...process.env, NGINX_ETC: dir, NGINX_TEST: `${process.execPath} ${file('nginx.cjs')}`, NGINX_RELOAD: `touch ${file('reloaded')}` },
      stdio: 'pipe',
    })
  /** every active directive, as nginx would see it from nginx.conf and conf.d */
  const sizes = async () => {
    const names = [file('nginx.conf'), ...(await readdir(file('conf.d'))).map((n) => path.join(file('conf.d'), n))]
    const text = (await Promise.all(names.map((n) => readFile(n, 'utf8')))).join('\n')
    return [...text.matchAll(/^[ \t]*server_names_hash_bucket_size[ \t]+(\d+);/gm)].map((m) => Number(m[1]))
  }
  const setUp = async (main: string) => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'c8-bucket-'))
    await mkdir(file('conf.d'))
    await writeFile(file('nginx.conf'), main)
    // Fake "nginx -t": fails when told to, and on a duplicate directive like the real one
    await writeFile(
      file('nginx.cjs'),
      `const fs = require('node:fs'), path = require('node:path')
const dir = ${JSON.stringify(dir)}
const files = ['nginx.conf', ...fs.readdirSync(path.join(dir, 'conf.d')).map((n) => 'conf.d/' + n)]
const found = files.map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\\n').match(/^[ \\t]*server_names_hash_bucket_size/gm) || []
if (found.length > 1 || fs.existsSync(path.join(dir, 'broken'))) process.exit(1)
`,
    )
  }

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('adds 256 once in the http block and can run again', async () => {
    await setUp('http {\n    # server_names_hash_bucket_size 64;\n    include conf.d/*.conf;\n}\n')
    run()
    run()
    expect(await sizes()).toEqual([256])
    expect(existsSync(file('reloaded'))).toBe(true)
  })

  it('raises an existing smaller value in place and keeps a larger one', async () => {
    await setUp('http {\n    server_names_hash_bucket_size 64;\n}\n')
    run()
    expect(await sizes()).toEqual([256])
    await writeFile(file('nginx.conf'), 'http {\n    server_names_hash_bucket_size 512;\n}\n')
    run()
    expect(await sizes()).toEqual([512])
  })

  it('puts the files back and does not reload when nginx -t fails', async () => {
    const main = 'http {\n    server_names_hash_bucket_size 64;\n}\n'
    await setUp(main)
    await writeFile(file('broken'), '')
    expect(run).toThrow()
    expect(await readFile(file('nginx.conf'), 'utf8')).toBe(main)
    expect(await readdir(file('conf.d'))).toEqual([])
    expect(existsSync(file('reloaded'))).toBe(false)
  })
})
