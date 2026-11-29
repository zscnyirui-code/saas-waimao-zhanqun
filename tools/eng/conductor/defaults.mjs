// 调度器默认配置（规格见 docs/engineering/CONDUCTOR-SPEC.md 第 1 节）。
// 仓库根目录的 .eng/conductor.json 可以逐键覆盖；数组整体替换。

const MIN = 60_000
const HOUR = 3_600_000

export const FAMILIES = Object.freeze(['claude', 'codex', 'gemini', 'deepseek'])

export const DEFAULT_CONFIG = Object.freeze({
  schema: 1,
  maxConcurrent: 3,
  wallMs: 90 * MIN,
  stallMs: 30 * MIN,
  probeEveryMs: MIN,
  maxRetries: 2,
  defaultCooldownMs: 5 * HOUR,
  // 所有者 2026-11-29 批准 DeepSeek 读取仓库代码
  approvals: { deepseek: true },
  leases: { mode: 'local', ttlMs: 15 * MIN, renewMs: 5 * MIN, remote: 'origin' },
  integration: {
    target: 'main',
    remote: 'origin',
    // 推送 main 需要所有者另行批准，默认只在本地快进
    push: false,
    gate: ['pnpm accept'],
  },
  pools: {
    claude: {
      enabled: true,
      maxConcurrent: 2,
      models: { strong: 'claude-opus-5-5', build: 'claude-sonnet-5-5', light: 'claude-haiku-5-5' },
      keys: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
    },
    codex: {
      enabled: true,
      maxConcurrent: 2,
      // 【猜测】型号名以 Codex CLI 当前可用为准，可在 .eng/conductor.json 覆盖
      models: { strong: 'gpt-5-codex', build: 'gpt-5-codex', light: 'gpt-5-codex-mini' },
      keys: ['OPENAI_API_KEY', 'CODEX_HOME'],
    },
    gemini: {
      enabled: true,
      maxConcurrent: 2,
      // 【猜测】型号名以 Gemini CLI 当前可用为准
      models: { strong: 'gemini-2.5-pro', build: 'gemini-2.5-pro', light: 'gemini-2.5-flash' },
      keys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT'],
    },
    deepseek: {
      enabled: true,
      maxConcurrent: 1,
      models: { build: 'deepseek-chat', light: 'deepseek-chat' },
      keys: ['DEEPSEEK_API_KEY'],
      // 【猜测】DeepSeek 的 Anthropic 兼容接口地址，阶段 0 实测
      baseUrl: 'https://api.deepseek.com/anthropic',
      budget: { dailyUsd: 3, monthlyUsd: 60 },
    },
  },
  categories: {
    security: ['FRZ-04', 'M-A2', 'M-A4', 'M-A5', 'M-E2', 'M-E3', 'M-E4', 'M-H5', 'M-H6', 'M-I2', 'M-I3', 'CH-2', 'CH-5', 'CH-7'],
    frontend: ['FRZ-09', 'ENG-10', 'M-C3', 'M-I7'],
    lowrisk: ['M-B7', 'M-C9', 'M-G1', 'M-G3', 'M-G4'],
  },
  // 账号档位（第 14.6 节）：工位用 host.plan 声明自己的档位。【猜测】数值按经验先定，所有者可在 .eng/conductor.json 调整
  planProfiles: {
    pro: { maxConcurrent: 1, pools: { claude: { maxConcurrent: 1, tiers: ['build', 'light'] } } },
    max: { maxConcurrent: 2, pools: { claude: { maxConcurrent: 2, tiers: ['strong', 'build', 'light'] } } },
    team: { maxConcurrent: 2, pools: { claude: { maxConcurrent: 2, tiers: ['strong', 'build', 'light'] } } },
  },
  placement: { 'FRZ-09': 'local-only', 'ENG-10': 'local-only', 'ENG-05': 'local-only', 'FRZ-07': 'heavy' },
  roles: {
    security: {
      test: ['gemini:strong', 'codex:strong'],
      implement: ['claude:strong'],
      review: ['codex:strong', 'gemini:strong'],
    },
    frontend: {
      test: ['gemini:strong', 'codex:strong'],
      implement: ['claude:build', 'claude:strong'],
      review: ['codex:strong', 'gemini:strong'],
    },
    backend: {
      test: ['gemini:strong', 'claude:strong', 'codex:strong'],
      implement: ['codex:build', 'claude:build', 'deepseek:build'],
      review: ['codex:strong', 'claude:strong', 'gemini:strong'],
    },
    lowrisk: {
      test: ['claude:strong', 'gemini:strong'],
      implement: ['deepseek:build', 'codex:build', 'claude:build'],
      review: ['codex:strong', 'claude:strong'],
    },
    infra: {
      test: ['gemini:strong', 'claude:strong'],
      implement: ['codex:build', 'claude:build'],
      review: ['claude:strong', 'codex:strong', 'gemini:strong'],
    },
    e2e: {
      test: ['gemini:strong', 'claude:strong'],
      implement: ['claude:build', 'codex:build'],
      review: ['codex:strong', 'claude:strong'],
    },
    review: {
      review: ['codex:strong', 'gemini:strong', 'claude:strong'],
    },
  },
})
