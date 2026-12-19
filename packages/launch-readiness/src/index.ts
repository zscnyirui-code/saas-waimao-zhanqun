// @platform/launch-readiness：开发方案 V4.4 §8.4 上线前九项检查一键实测核验引擎与 20 家合成种子商户基准评估。

import {
  runCheck01ModuleAcceptance,
  runCheck02SevenMainChains,
  runCheck03TenantIsolation,
  runCheck04WalletConcurrencyAndRecon,
  runCheck05ModelSafetyAndSeedBenchmark,
} from './checks-core.ts'
import {
  formatLaunchReadinessMarkdown,
  runCheck06DeterministicGuards,
  runCheck07SocialSevenGates,
  runCheck08PaymentZeroPanAndIdempotency,
  runCheck09ReleaseAndWorkflowRollback,
} from './checks-governance.ts'
import { runSynthetic20MerchantBenchmark } from './synthetic-benchmark.ts'
import { LAUNCH_CHECK_IDS, type LaunchCheckItemResult, type LaunchReadinessReport, type LaunchReadinessRunner } from './types.ts'

export * from './buyer-rtl-theme-audit.ts'
export * from './injection-corpora.ts'
export * from './quality-gate-matrix.ts'
export * from './types.ts'

export function createLaunchReadinessRunner(): LaunchReadinessRunner {
  return {
    runSynthetic20MerchantBenchmark,

    async runAllNineLaunchChecks(): Promise<LaunchReadinessReport> {
      const syntheticSeedBenchmark = await runSynthetic20MerchantBenchmark()

      const checks: readonly LaunchCheckItemResult[] = [
        await runCheck01ModuleAcceptance(),
        await runCheck02SevenMainChains(),
        await runCheck03TenantIsolation(),
        await runCheck04WalletConcurrencyAndRecon(),
        runCheck05ModelSafetyAndSeedBenchmark(syntheticSeedBenchmark),
        runCheck06DeterministicGuards(),
        runCheck07SocialSevenGates(),
        await runCheck08PaymentZeroPanAndIdempotency(),
        await runCheck09ReleaseAndWorkflowRollback(),
      ]

      const orderedChecks = LAUNCH_CHECK_IDS.map((id) => {
        const found = checks.find((c) => c.id === id)
        if (!found) {
          throw new Error(`missing check item for ${id}`)
        }
        return found
      })

      const allLocalMechanismsGreen = orderedChecks.every((c) => c.localMechanismPassed) && syntheticSeedBenchmark.allPassed
      const baseReport: Omit<LaunchReadinessReport, 'markdownSummary'> = {
        generatedAtIso: new Date().toISOString(),
        allLocalMechanismsGreen,
        checks: orderedChecks,
        syntheticSeedBenchmark,
      }

      return {
        ...baseReport,
        markdownSummary: formatLaunchReadinessMarkdown(baseReport),
      }
    },
  }
}
