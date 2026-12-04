// 商户后台的模型网关入口。网关运行时（端点、提供方资格、同意书、钱包闸门、虚拟密钥）要从数据库与运营配置装配，
// 真实模型凭据由所有者配置后在 FU-C3-PUCK-D-GW 里接上；在那之前返回 null，调用方退回沙盒提议器并明确提示。
import type { ModelGateway } from '@platform/core'
import type { PageSession } from './pages.ts'

/** 网关按租户装配（计量与扣费落到会话租户的钱包），所以必须带会话；不许做成进程级单例 */
export function getModelGateway(_session: PageSession): ModelGateway | null {
  return null
}
