#!/usr/bin/node
// Root helper for merchant domain certificates. Installed once as /usr/local/sbin/waimao-cert (root:root 0755)
// by install-certificates.sh; the deploy user may run exactly this file through sudo.
//   waimao-cert issue <hostname>    write the nginx site, obtain or renew the Let's Encrypt certificate
//   waimao-cert remove <hostname>   delete the nginx site and the certificate
// It only ever touches files named after that one hostname, and puts the previous file back when nginx -t fails.
// Prints one JSON line. Must stay self-contained: it runs as root, outside the deploy-writable tree.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')

const DEFAULTS = {
  nginx: ['/usr/sbin/nginx'],
  reload: ['/usr/bin/systemctl', 'reload', 'nginx'],
  certbot: ['/usr/bin/certbot'],
  confDir: '/etc/nginx/conf.d',
  liveDir: '/etc/letsencrypt/live',
  webroot: '/var/www/waimao-acme',
  lockFile: '/run/waimao-cert.lock',
  upstream: 'http://127.0.0.1:3400',
}

const HOSTNAME_RE = /^(?=.{4,200}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const RESERVED = [
  'residential-agent.com',
  'neutral-host.test',
  'trade-platform.example',
  'local',
  'localhost',
  'internal',
  'invalid',
  'onion',
  'arpa',
  'test',
  'example',
  'pages.dev',
  'workers.dev',
  'nip.io',
  'sslip.io',
  'xip.io',
]

function allowedHostname(value) {
  return typeof value === 'string' && HOSTNAME_RE.test(value) && !RESERVED.some((zone) => value === zone || value.endsWith(`.${zone}`))
}

function proxyLocation(config) {
  return `    location / {
        proxy_pass ${config.upstream};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 60s;
    }`
}

function site(config, hostname, withTls) {
  const http = `server {
    listen 80;
    listen [::]:80;
    server_name ${hostname};
    server_tokens off;
    client_max_body_size 10m;
    auth_basic off;

    location /.well-known/acme-challenge/ {
        root ${config.webroot};
        default_type text/plain;
    }

${proxyLocation(config)}
}
`
  if (!withTls) return http
  const live = path.join(config.liveDir, certName(hostname))
  return `${http}
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name ${hostname};
    server_tokens off;
    client_max_body_size 10m;
    auth_basic off;
    ssl_certificate ${live}/fullchain.pem;
    ssl_certificate_key ${live}/privkey.pem;

${proxyLocation(config)}
}
`
}

const certName = (hostname) => `waimao-${hostname}`

function exec(command, args) {
  return execFileSync(command[0], [...command.slice(1), ...args], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60 * 1000, encoding: 'utf8' })
}

function lock(config) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(config.lockFile, String(process.pid), { flag: 'wx', mode: 0o600 })
      return true
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      const owner = Number(fs.readFileSync(config.lockFile, 'utf8'))
      try {
        if (owner > 0) process.kill(owner, 0)
        return false
      } catch {
        fs.rmSync(config.lockFile, { force: true })
      }
    }
  }
  return false
}

/** Writes (or deletes, content null) the one site file, checks and reloads nginx; restores on failure. */
function apply(config, file, content) {
  const previous = fs.existsSync(file) ? fs.readFileSync(file) : null
  // Written next to the live file and renamed over it: a write that is cut short (the caller's file size
  // limit, a full disk) never leaves half a site in nginx's configuration. nginx includes only *.conf.
  const put = (value) => {
    if (value === null) return fs.rmSync(file, { force: true })
    fs.writeFileSync(`${file}.tmp`, value, { mode: 0o644 })
    fs.renameSync(`${file}.tmp`, file)
  }
  put(content)
  try {
    exec(config.nginx, ['-t'])
    exec(config.reload, [])
  } catch (err) {
    err.server = true
    put(previous)
    try {
      exec(config.nginx, ['-t'])
      exec(config.reload, [])
    } catch {
      // the previous state was already broken; nothing more to restore
    }
    throw err
  }
}

function notAfter(config, hostname) {
  try {
    const pem = fs.readFileSync(path.join(config.liveDir, certName(hostname), 'fullchain.pem'), 'utf8')
    return new Date(new crypto.X509Certificate(pem).validTo).toISOString()
  } catch {
    return undefined
  }
}

const installed = (config, hostname) => fs.existsSync(path.join(config.liveDir, certName(hostname), 'fullchain.pem'))

// Only an answer about this domain's validation marks it failed; anything else is the server's problem
function failureReason(err) {
  if (err.server) return 'SERVER_CONFIG'
  const text = `${err.stderr || ''}\n${err.stdout || ''}`
  if (/too many|rate.?limit/i.test(text)) return 'RATE_LIMITED'
  if (/\bCAA\b/.test(text)) return 'CAA_RESTRICTED'
  if (/challenges? (have )?failed|unauthorized|DNS problem|during secondary validation|timeout during connect|rejectedIdentifier/i.test(text))
    return 'CERTIFICATE_FAILED'
  return 'SERVER_CONFIG'
}

function run(argv, config = DEFAULTS) {
  const [op, hostname] = argv
  if (argv.length !== 2 || (op !== 'issue' && op !== 'remove')) return { ok: false, reason: 'USAGE' }
  if (!allowedHostname(hostname)) return { ok: false, reason: 'INVALID_HOSTNAME' }
  if (!lock(config)) return { ok: false, reason: 'BUSY' }
  const file = path.join(config.confDir, `waimao-cert-${hostname}.conf`)
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null
  try {
    if (op === 'remove') {
      apply(config, file, null)
      if (installed(config, hostname)) exec(config.certbot, ['delete', '--non-interactive', '--cert-name', certName(hostname)])
      return { ok: true }
    }
    fs.mkdirSync(config.webroot, { recursive: true, mode: 0o755 })
    apply(config, file, site(config, hostname, installed(config, hostname)))
    exec(config.certbot, [
      'certonly',
      '--non-interactive',
      '--agree-tos',
      '--keep-until-expiring',
      '--webroot',
      '--webroot-path',
      config.webroot,
      '--cert-name',
      certName(hostname),
      '-d',
      hostname,
      '--deploy-hook',
      'systemctl reload nginx',
    ])
    apply(config, file, site(config, hostname, true))
    return { ok: true, notAfter: notAfter(config, hostname) }
  } catch (err) {
    // Back to what this hostname had before the call
    try {
      apply(config, file, before)
    } catch {
      // apply already restored what it could
    }
    return { ok: false, reason: failureReason(err), notAfter: notAfter(config, hostname) }
  } finally {
    fs.rmSync(config.lockFile, { force: true })
  }
}

module.exports = { run, allowedHostname, DEFAULTS }

if (require.main === module) {
  process.umask(0o022)
  process.stdout.write(`${JSON.stringify(run(process.argv.slice(2)))}\n`)
}
