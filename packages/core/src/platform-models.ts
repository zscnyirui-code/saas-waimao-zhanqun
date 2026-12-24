// The models this deployment can actually call (H1-02). Admin routes only to these; ops registers them in model_endpoint.

export interface PlatformModel {
  readonly key: string
  readonly model: string
}

export interface PlatformModelConfig {
  readonly baseUrl: string
  /** null = the operator has not said who serves it or where; such a model cannot be registered */
  readonly provider: string | null
  readonly dataRegion: string | null
  /** The first one is the default */
  readonly models: readonly PlatformModel[]
}

const KNOWN_HOSTS: Readonly<Record<string, readonly [provider: string, dataRegion: string]>> = {
  'api.deepseek.com': ['deepseek', 'CN'],
  'dashscope.aliyuncs.com': ['dashscope', 'CN'],
  'dashscope-intl.aliyuncs.com': ['dashscope_intl', 'SG'],
}

/** AI_GATEWAY_BASE_URL and AI_GATEWAY_MODEL (comma separated); the API key is checked by the caller that needs it. */
export function parsePlatformModels(env: Readonly<Record<string, string | undefined>>): PlatformModelConfig | null {
  const baseUrl = env.AI_GATEWAY_BASE_URL?.trim().replace(/\/+$/, '')
  const names = (env.AI_GATEWAY_MODEL ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  if (!baseUrl || names.length === 0) return null
  const known = KNOWN_HOSTS[URL.parse(baseUrl)?.hostname ?? '']
  const region = env.AI_GATEWAY_DATA_REGION?.trim().toUpperCase()
  return {
    baseUrl,
    provider: env.AI_GATEWAY_PROVIDER?.trim().toLowerCase() || known?.[0] || null,
    dataRegion: known?.[1] ?? (region && /^[A-Z]{2}$/.test(region) ? region : null),
    models: names.map((model, i) => ({ model, key: (i === 0 && env.AI_GATEWAY_ENDPOINT_KEY?.trim()) || model })),
  }
}
