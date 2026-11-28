// B1 进程内无网络沙箱资料解析器、安全脱宏防炸弹校验与五源统一候选事实导入管线统一出口。

import { analyzeSourceFileDeletion, filterValidCandidateFacts, importExternalSourceToFacts } from './candidate-facts.ts'
import { parseInProcessDocumentBlocks } from './document-parser.ts'
import { importProductTableRows, suggestTableColumnMappings } from './table-importer.ts'
import type { IntakeParserEngine } from './types.ts'
import { createUploadRegistryStore } from './upload-inspector.ts'

export * from './async-ocr-pipeline.ts'
export * from './types.ts'

/** 构建 B1 进程内进件与解析引擎实例（无网络沙箱，按实例维护租户隔离文件状态） */
export function createIntakeParserEngine(): IntakeParserEngine {
  const uploadStore = createUploadRegistryStore()

  return {
    inspectAndRegisterUpload: uploadStore.inspectAndRegisterUpload,
    reclassifyToPublic: uploadStore.reclassifyToPublic,
    parseInProcessDocument: parseInProcessDocumentBlocks,
    suggestTableColumnMappings,
    importProductTable: importProductTableRows,
    filterValidCandidateFacts,
    importExternalSource: importExternalSourceToFacts,
    deleteSourceFile: analyzeSourceFileDeletion,
  }
}
