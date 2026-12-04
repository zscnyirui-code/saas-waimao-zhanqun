// 商户后台的模型网关入口。网关运行时（端点、提供方资格、同意书、钱包闸门、虚拟密钥）要从数据库与运营配置装配，
// 真实模型凭据由所有者配置后在 FU-C3-PUCK-D-GW 里接上；在那之前返回 null，调用方退回沙盒提议器并明确提示。
import type { ModelGateway } from '@platform/core'

export function getModelGateway(): ModelGateway | null {
  return null
}
