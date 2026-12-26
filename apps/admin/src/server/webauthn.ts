// WebAuthn (A1-06 passkeys) server checks on node:crypto: client data, authenticator data, COSE public keys and signatures.
import { createHash, createPublicKey, type KeyObject, verify } from 'node:crypto'
import { AppError } from '@platform/core'

const FLAG_PRESENT = 0x01
const FLAG_VERIFIED = 0x04
const FLAG_ATTESTED = 0x40

export interface RelyingParty {
  readonly rpId: string
  readonly origin: string
}

const reject = (why: string): never => {
  throw new AppError('validation_failed', `Passkey check failed: ${why}`)
}

const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest()

export function fromBase64Url(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(value)) return reject('encoding')
  return Buffer.from(value, 'base64url')
}

/** Just enough CBOR for attestation objects and COSE keys: integers, byte and text strings, arrays, maps. */
function readCbor(data: Buffer, start: number): { value: unknown; end: number } {
  const head = data[start]
  if (head === undefined) return reject('truncated data')
  const major = head >> 5
  const info = head & 0x1f
  let at = start + 1
  let length = info
  if (info >= 24) {
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : reject('unsupported encoding')
    if (at + size > data.length) return reject('truncated data')
    length = data.readUIntBE(at, size)
    at += size
  }
  if (major === 0) return { value: length, end: at }
  if (major === 1) return { value: -1 - length, end: at }
  if (major === 2 || major === 3) {
    if (at + length > data.length) return reject('truncated data')
    const bytes = data.subarray(at, at + length)
    return { value: major === 2 ? bytes : bytes.toString('utf8'), end: at + length }
  }
  if (major === 4 || major === 5) {
    const items: unknown[] = []
    for (let i = 0; i < length * (major === 4 ? 1 : 2); i++) {
      const next = readCbor(data, at)
      items.push(next.value)
      at = next.end
    }
    if (major === 4) return { value: items, end: at }
    const map = new Map<unknown, unknown>()
    for (let i = 0; i < items.length; i += 2) map.set(items[i], items[i + 1])
    return { value: map, end: at }
  }
  return reject('unsupported encoding')
}

/** COSE_Key → Node key: ES256 (P-256) or RS256 only. */
function coseToKey(cose: unknown): KeyObject {
  if (!(cose instanceof Map)) return reject('public key')
  const part = (label: number) => {
    const bytes = cose.get(label)
    return Buffer.isBuffer(bytes) ? bytes.toString('base64url') : reject('public key')
  }
  if (cose.get(1) === 2 && cose.get(3) === -7 && cose.get(-1) === 1) {
    return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: part(-2), y: part(-3) }, format: 'jwk' })
  }
  if (cose.get(1) === 3 && cose.get(3) === -257) {
    return createPublicKey({ key: { kty: 'RSA', n: part(-1), e: part(-2) }, format: 'jwk' })
  }
  return reject('unsupported algorithm')
}

function checkClientData(clientDataJSON: Buffer, type: 'webauthn.create' | 'webauthn.get', challenge: string, rp: RelyingParty): void {
  let data: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown }
  try {
    data = JSON.parse(clientDataJSON.toString('utf8'))
  } catch {
    reject('client data')
    return
  }
  if (data.type !== type) reject('type')
  if (data.challenge !== challenge) reject('challenge')
  if (data.origin !== rp.origin || data.crossOrigin === true) reject('origin')
}

function checkAuthData(authData: Buffer, rp: RelyingParty): { flags: number; signCount: number } {
  if (authData.length < 37) return reject('authenticator data')
  if (!authData.subarray(0, 32).equals(sha256(rp.rpId))) reject('relying party')
  const flags = authData[32] ?? 0
  if (!(flags & FLAG_PRESENT)) reject('user presence')
  if (!(flags & FLAG_VERIFIED)) reject('user verification')
  return { flags, signCount: authData.readUInt32BE(33) }
}

export function verifyRegistration(input: {
  readonly clientDataJSON: unknown
  readonly attestationObject: unknown
  readonly challenge: string
  readonly rp: RelyingParty
}): { credentialId: Buffer; publicKey: Buffer; signCount: number } {
  checkClientData(fromBase64Url(input.clientDataJSON), 'webauthn.create', input.challenge, input.rp)
  const attestation = readCbor(fromBase64Url(input.attestationObject), 0).value
  const authData = attestation instanceof Map ? attestation.get('authData') : null
  if (!Buffer.isBuffer(authData)) return reject('attestation')
  const { flags, signCount } = checkAuthData(authData, input.rp)
  if (!(flags & FLAG_ATTESTED) || authData.length < 55) return reject('no credential')
  const idEnd = 55 + authData.readUInt16BE(53)
  if (idEnd > authData.length || idEnd === 55 || idEnd - 55 > 1023) return reject('credential id')
  const key = coseToKey(readCbor(authData, idEnd).value)
  return { credentialId: Buffer.from(authData.subarray(55, idEnd)), publicKey: key.export({ type: 'spki', format: 'der' }), signCount }
}

export function verifyAssertion(input: {
  readonly clientDataJSON: unknown
  readonly authenticatorData: unknown
  readonly signature: unknown
  readonly publicKey: Buffer
  readonly storedSignCount: number
  readonly challenge: string
  readonly rp: RelyingParty
}): { signCount: number } {
  const clientData = fromBase64Url(input.clientDataJSON)
  checkClientData(clientData, 'webauthn.get', input.challenge, input.rp)
  const authData = fromBase64Url(input.authenticatorData)
  const { signCount } = checkAuthData(authData, input.rp)
  const key = createPublicKey({ key: input.publicKey, type: 'spki', format: 'der' })
  if (!verify('sha256', Buffer.concat([authData, sha256(clientData)]), key, fromBase64Url(input.signature))) reject('signature')
  // Authenticators without a counter always report 0; otherwise it has to move forward
  if ((signCount !== 0 || input.storedSignCount !== 0) && signCount <= input.storedSignCount) reject('sign count')
  return { signCount }
}
