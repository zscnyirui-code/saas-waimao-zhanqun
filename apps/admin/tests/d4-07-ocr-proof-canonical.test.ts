import { describe, expect, it } from 'vitest'
import { signCardOcrProof, verifyCardOcrProof } from '@/server/card-ocr'

const claims = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  userId: '00000000-0000-4000-8000-000000000002',
  nowMs: 1_798_000_000_000,
}
const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', SESSION_SECRET: ['synthetic', 'receipt', 'test'].join('-') }
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function signedParts() {
  const proof = signCardOcrProof(claims, env)
  const [version, stamp, nonce, mac] = proof.split('.')
  if (!version || !stamp || !nonce || !mac) throw new Error('Missing signed proof part')
  expect(verifyCardOcrProof(proof, claims, env)).toBe(true)
  return { proof, version, stamp, nonce, mac }
}

describe('D4-07 OCR proof has one canonical wire encoding', () => {
  it('rejects base64url MAC aliases decoding to identical signature bytes', () => {
    const { version, stamp, nonce, mac } = signedParts()
    const last = alphabet.indexOf(mac.slice(-1))
    const alias = mac.slice(0, -1) + alphabet[last ^ 1]
    expect(alias).not.toBe(mac)
    expect(Buffer.from(alias, 'base64url')).toEqual(Buffer.from(mac, 'base64url'))
    expect(verifyCardOcrProof([version, stamp, nonce, alias].join('.'), claims, env)).toBe(false)
  })

  it('rejects leading-zero timestamps that parse to the same signed value', () => {
    const { version, stamp, nonce, mac } = signedParts()
    expect(Number('0' + stamp)).toBe(Number(stamp))
    expect(verifyCardOcrProof([version, '0' + stamp, nonce, mac].join('.'), claims, env)).toBe(false)
  })

  it('rejects terminal line breaks that a regexp end anchor could otherwise ignore', () => {
    const { proof } = signedParts()
    expect(verifyCardOcrProof(proof + '\n', claims, env)).toBe(false)
  })
})
