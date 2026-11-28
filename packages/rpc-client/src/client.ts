// 零样板类型安全 Admin / Ops RPC 客户端实现（自动注入鉴权头、多语言头、幂等键、工单头，并统一解码 RpcClientError）。

import type { ErrorCode } from '@platform/core'
import {
  type AdminRpcClientConfig,
  type OpsRpcCallOptions,
  type OpsRpcClientConfig,
  type RpcCallOptions,
  RpcClientError,
  type TypedAdminRpcClient,
  type TypedOpsRpcClient,
} from './types.ts'

function buildRpcUrl(baseUrl: string, procedureName: string): string {
  const trimmedBase = baseUrl.trim().replace(/\/+$/, '')
  const trimmedProc = procedureName.trim().replace(/^\/+/, '')
  return `${trimmedBase}/api/rpc/${trimmedProc}`
}

async function decodeRpcResponse<TOutput>(response: Response): Promise<TOutput> {
  let parsed: unknown = null
  try {
    const raw = await response.text()
    parsed = raw.trim().length > 0 ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }

  if (response.ok) {
    if (parsed !== null && typeof parsed === 'object' && 'ok' in parsed && (parsed as { ok?: unknown }).ok === true) {
      return (parsed as unknown as { data: TOutput }).data
    }
    return parsed as TOutput
  }

  let errorCode: ErrorCode | 'network_error' = 'internal'
  let message = `RPC request failed with status ${response.status}`

  if (parsed !== null && typeof parsed === 'object') {
    const obj = parsed as { error?: { code?: unknown; message?: unknown }; code?: unknown; message?: unknown }
    const rawCode = obj.error?.code ?? obj.code
    const rawMsg = obj.error?.message ?? obj.message
    if (typeof rawCode === 'string' && rawCode.trim().length > 0) {
      errorCode = rawCode.trim() as ErrorCode
    }
    if (typeof rawMsg === 'string' && rawMsg.trim().length > 0) {
      message = rawMsg.trim()
    }
  }

  throw new RpcClientError(errorCode, message, response.status)
}

export function createAdminRpcClient(config: AdminRpcClientConfig): TypedAdminRpcClient {
  const fetchFn = config.fetchImpl ?? ((req: Request) => fetch(req))
  const defaultLocale = config.defaultLocale ?? 'zh-CN'

  return {
    async call<TOutput = unknown>(procedureName: string, input: Record<string, unknown> = {}, opts?: RpcCallOptions): Promise<TOutput> {
      const headers = new Headers({
        'content-type': 'application/json',
        'accept-language': opts?.acceptLanguage ?? defaultLocale,
      })

      const token = await config.getBearerToken()
      if (typeof token === 'string' && token.trim().length > 0) {
        headers.set('authorization', `Bearer ${token.trim()}`)
      }
      if (typeof opts?.idempotencyKey === 'string' && opts.idempotencyKey.trim().length > 0) {
        const cleanKey = opts.idempotencyKey.trim()
        headers.set('idempotency-key', cleanKey)
        headers.set('x-idempotency-key', cleanKey)
      }

      const request = new Request(buildRpcUrl(config.baseUrl, procedureName), {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      })

      let response: Response
      try {
        response = await fetchFn(request)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network request failed'
        throw new RpcClientError('network_error', msg, 0)
      }

      return decodeRpcResponse<TOutput>(response)
    },
  }
}

export function createOpsRpcClient(config: OpsRpcClientConfig): TypedOpsRpcClient {
  const fetchFn = config.fetchImpl ?? ((req: Request) => fetch(req))
  const defaultLocale = config.defaultLocale ?? 'zh-CN'

  return {
    async call<TOutput = unknown>(procedureName: string, input: Record<string, unknown>, opts: OpsRpcCallOptions): Promise<TOutput> {
      const ticketId = typeof opts?.ticketId === 'string' ? opts.ticketId.trim() : ''
      const reason = typeof opts?.reason === 'string' ? opts.reason.trim() : ''

      const headers = new Headers({
        'content-type': 'application/json',
        'accept-language': opts?.acceptLanguage ?? defaultLocale,
        'x-ops-ticket-id': ticketId,
        'x-ops-reason': reason,
      })

      const token = await config.getBearerToken()
      if (typeof token === 'string' && token.trim().length > 0) {
        headers.set('authorization', `Bearer ${token.trim()}`)
      }

      const bodyPayload: Record<string, unknown> = {
        ...input,
        ticketId,
        reason,
      }

      const request = new Request(buildRpcUrl(config.baseUrl, procedureName), {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      })

      let response: Response
      try {
        response = await fetchFn(request)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network request failed'
        throw new RpcClientError('network_error', msg, 0)
      }

      return decodeRpcResponse<TOutput>(response)
    },
  }
}
