// Browser side of the WebAuthn ceremonies: server JSON options → authenticator → JSON the server can verify.

type Json = Record<string, unknown>

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})
const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback)

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

export function bytesToBase64Url(value: ArrayBuffer | null | undefined): string {
  if (!value) return ''
  return btoa(String.fromCharCode(...new Uint8Array(value)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** Null when the browser returned nothing; throws the browser's own error (NotAllowedError, InvalidStateError…). */
export async function createPasskey(raw: unknown): Promise<Json | null> {
  const options = record(raw)
  const rp = record(options.rp)
  const user = record(options.user)
  const exclude = Array.isArray(options.excludeCredentials) ? options.excludeCredentials : []
  const created = (await navigator.credentials.create({
    publicKey: {
      challenge: base64UrlToBytes(text(options.challenge)),
      rp: { id: text(rp.id) || undefined, name: text(rp.name, 'Merchant Admin') },
      user: { id: base64UrlToBytes(text(user.id)), name: text(user.name, 'merchant'), displayName: text(user.displayName, 'Merchant') },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      excludeCredentials: exclude.map((item) => ({ type: 'public-key' as const, id: base64UrlToBytes(text(record(item).id)) })),
      authenticatorSelection: record(options.authenticatorSelection) as AuthenticatorSelectionCriteria,
      attestation: 'none',
    },
  })) as PublicKeyCredential | null
  if (!created?.id) return null
  const response = created.response as AuthenticatorAttestationResponse
  return {
    id: created.id,
    type: created.type ?? 'public-key',
    clientDataJSON: bytesToBase64Url(response?.clientDataJSON),
    attestationObject: bytesToBase64Url(response?.attestationObject),
    transports: typeof response?.getTransports === 'function' ? response.getTransports() : [],
  }
}

export async function getPasskey(raw: unknown): Promise<Json | null> {
  const options = record(raw)
  const found = (await navigator.credentials.get({
    publicKey: { challenge: base64UrlToBytes(text(options.challenge)), rpId: text(options.rpId), userVerification: 'required' },
  })) as PublicKeyCredential | null
  if (!found?.id) return null
  const response = found.response as AuthenticatorAssertionResponse
  return {
    id: found.id,
    clientDataJSON: bytesToBase64Url(response.clientDataJSON),
    authenticatorData: bytesToBase64Url(response.authenticatorData),
    signature: bytesToBase64Url(response.signature),
    userHandle: bytesToBase64Url(response.userHandle),
  }
}
