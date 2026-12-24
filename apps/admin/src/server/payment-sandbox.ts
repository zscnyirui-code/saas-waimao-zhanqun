// Sandbox payments: a test payment credits the wallet without any money moving. Off unless the server sets
// payment_sandbox_enabled in secrets.json (infra/deploy/run-admin.mjs turns that into this variable).
export const SANDBOX_PROVIDER = 'sandbox'
export const SANDBOX_NOTE = 'SANDBOX test payment, no real money collected'

export function paymentSandboxEnabled(): boolean {
  return process.env.PAYMENT_SANDBOX_ENABLED === '1'
}
