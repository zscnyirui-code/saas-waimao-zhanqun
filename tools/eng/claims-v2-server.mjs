#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFileSync, lstatSync, realpathSync } from 'node:fs'
import { createServer } from 'node:https'
import { dirname, resolve } from 'node:path'
import { openClaimStore } from './lib/claims-v2.mjs'

const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})$/
const maxRequestBytes = 2048
const required = (name) => {
  if (!process.env[name]) throw new Error('missing configuration')
  return process.env[name]
}
const privatePath = (name, directory = false) => {
  const path = realpathSync(required(name))
  const s = lstatSync(path)
  if ((directory ? !s.isDirectory() : !s.isFile()) || (s.mode & 0o077) !== 0) throw new Error('unsafe permissions')
  return path
}
const status = { unauthorized: 401, claimed_elsewhere: 409, not_current: 409, invalid_request: 400, claims_unavailable: 503 }

function send(response, result) {
  response.writeHead(result.ok ? 200 : (status[result.code] ?? 503), {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(result))
}

function start() {
  process.umask(0o077)
  const file = resolve(required('ENG_CLAIM_DB'))
  const parent = realpathSync(dirname(file))
  const d = lstatSync(parent)
  if (parent !== dirname(file) || !d.isDirectory() || (d.mode & 0o077) !== 0) throw new Error('unsafe storage')
  try {
    const info = lstatSync(file)
    if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error('unsafe storage')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const list = JSON.parse(readFileSync(privatePath('ENG_CLAIM_GRANTS'), 'utf8'))
  if (!Array.isArray(list) || list.length === 0 || list.length > 1000) throw new Error('invalid grant file')
  const grants = new Map()
  for (const { digest, repositoryId, branch, subject, access } of list) {
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || grants.has(digest) ||
      typeof repositoryId !== 'string' || typeof branch !== 'string' || typeof subject !== 'string' ||
      !['read', 'write'].includes(access)) throw new Error('invalid grant')
    grants.set(digest, { repositoryId, branch, subject, access })
  }

  const tls = { key: readFileSync(privatePath('ENG_CLAIM_KEY')), cert: readFileSync(required('ENG_CLAIM_CERT')), minVersion: 'TLSv1.2' }
  const host = process.env.ENG_CLAIM_HOST ?? '127.0.0.1'
  const port = Number(process.env.ENG_CLAIM_PORT ?? '9443')
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid port')
  const store = openClaimStore(file)
  const service = createServer({ ...tls, headersTimeout: 5000, requestTimeout: 8000 }, async (request, response) => {
    if (request.url !== '/v1/claim' || request.method !== 'POST' || request.headers['content-type'] !== 'application/json')
      return send(response, { ok: false, code: 'invalid_request' })
    const match = TOKEN.exec(request.headers.authorization ?? '')
    const grant = match ? grants.get(createHash('sha256').update(match[1]).digest('hex')) : null
    if (!grant) return send(response, { ok: false, code: 'unauthorized' })
    let result
    try {
      const parts = []
      let bytes = 0
      for await (const part of request) {
        bytes += part.length
        if (bytes > maxRequestBytes) {
          request.destroy()
          return
        }
        parts.push(part)
      }
      const command = JSON.parse(Buffer.concat(parts).toString('utf8'))
      result = grant.access === 'read' && command?.operation !== 'availability'
        ? { ok: false, code: 'unauthorized' } : store.handle(grant, command)
    } catch {
      result = { ok: false, code: 'invalid_request' }
    }
    send(response, result)
  })
  service.once('error', () => {
    console.error('claims coordinator did not start')
    process.exitCode = 1
  })
  service.listen(port, host, () => console.log(JSON.stringify({ port: service.address().port })))
}

try { start() } catch {
  console.error('claims coordinator configuration or storage unavailable')
  process.exitCode = 1
}
