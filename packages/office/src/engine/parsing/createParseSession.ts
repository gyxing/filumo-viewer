import {
  isOfficeSourceError,
  normalizeOfficeFileViewerError,
  OfficeFileViewerError,
} from '../errors/OfficeFileViewerError';
import type { OfficeInput } from '../io/OfficeInput';
import { isOfficeRangeInput } from '../io/OfficeInput';
import { OFFICE_LARGE_FILE_THRESHOLDS } from '../performance/officePerformanceThresholds';
import type { ParsedOfficeFile } from '../preview';
import { OfficeResourceLimitError } from '../resource-policy/OfficeResourceLimitError';
import {
  assertOfficeFileSize,
  validateOfficeResourcePolicy,
} from '../resource-policy/OfficeResourcePolicy';
import {
  createOfficeDocumentSession,
  type OfficeDocumentSession,
} from '../session';
import { tryDetectPreviewKind, type PreviewKind } from './formatDefinitions';
import {
  loadOfficeSessionAdapterFactory,
  loadOfficeSourcePreviewFactory,
} from './formatParserRegistry';
import type {
  OfficeFileViewerParseSession,
  OfficeFileViewerPreviewHandle,
  OfficeFileViewerPreviewState,
} from './internalTypes';
import { createRuntime } from './runtime/createRuntime';
import { MainThreadRuntime } from './runtime/MainThreadRuntime';
import { WorkerSourceClient } from './runtime/source/WorkerSourceClient';
import { isWorkerStartupError, WorkerRuntime } from './runtime/WorkerRuntime';
import type { OfficeFormatSessionAdapter } from './sessionAdapters/types';
import type {
  OfficeParseOptions,
  OfficeParseSession,
  OfficeParseSessionStatus,
  ParseProgress,
} from './types';

/** 解析前通过可选的实例级注册表选择外部插件；未配置时返回 undefined。 */
export async function resolveOfficePlugin(
  file: File,
  options: OfficeParseOptions,
  signal?: AbortSignal,
) {
  return options.pluginRegistry?.resolve(file, signal);
}
/** 加密 OOXML 使用 CFB 外层封装，而普通 OOXML 必须以 ZIP 签名开头。 */
const CFB_FILE_SIGNATURE = [
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
] as const;

/** 在进入 ZIP 读取器前识别加密 OOXML，避免向调用方暴露模糊解压错误。 */
async function assertOoxmlFileIsNotEncrypted(
  file: OfficeInput,
  kind: PreviewKind,
  signal: AbortSignal,
): Promise<void> {
  if (kind !== 'docx' && kind !== 'xlsx' && kind !== 'pptx') return;
  const signature = isOfficeRangeInput(file)
    ? await file.read(0, Math.min(file.size, CFB_FILE_SIGNATURE.length), signal)
    : new Uint8Array(
        await file.slice(0, CFB_FILE_SIGNATURE.length).arrayBuffer(),
      );
  const isCfb = CFB_FILE_SIGNATURE.every(
    (value, index) => signature[index] === value,
  );
  if (!isCfb) return;
  throw new OfficeFileViewerError(
    'ENCRYPTED_FILE',
    '暂不支持密码加密的 OOXML 文件',
    { stage: 'format', previewKind: kind, fileName: file.name },
  );
}
function createParseSession(
  file: OfficeInput,
  kind: PreviewKind,
  options: OfficeParseOptions,
  enablePartial: boolean,
  documentSession: OfficeDocumentSession,
): OfficeFileViewerParseSession {
  const listeners = new Set<(progress: ParseProgress) => void>();
  const partialListeners = new Set<
    (preview: OfficeFileViewerPreviewState) => void
  >();
  let runtime: MainThreadRuntime | WorkerRuntime | undefined;
  let sessionAdapter: OfficeFormatSessionAdapter | undefined;
  let workerSourceClient: WorkerSourceClient | undefined;
  let unregisterWorkerSource: (() => void) | undefined;
  let status: OfficeParseSessionStatus = 'starting';
  let partialResult: OfficeFileViewerPreviewState | undefined;
  let ownershipTransferred = false;
  if (isOfficeRangeInput(file))
    documentSession.register({ dispose: () => file.close() });

  const emitProgress = (progress: ParseProgress) => {
    listeners.forEach((listener) => {
      try {
        listener(progress);
      } catch (listenerError) {
        // 调用方进度回调不能破坏解析任务本身。
        void listenerError;
      }
    });
  };

  const emitPartial = (preview: OfficeFileViewerPreviewState) => {
    if (!enablePartial) return;
    partialListeners.forEach((listener) => {
      try {
        listener(preview);
      } catch (listenerError) {
        // 调用方的渐进渲染异常不能中断底层文件解析。
        void listenerError;
      }
    });
  };

  const emitSourcePreviewPartial = (preview: OfficeFileViewerPreviewState) => {
    if (!enablePartial || preview.mode !== 'source') return;
    partialResult = preview;
    partialListeners.forEach((listener) => {
      try {
        listener(preview);
      } catch (listenerError) {
        // Source 的订阅者异常不能中断结构读取、页面测量或按需加载。
        void listenerError;
      }
    });
  };

  const run = async () => {
    status = 'running';
    const workerMode = options.worker ?? 'auto';
    const resourcePolicy = options.resourcePolicy;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      validateOfficeResourcePolicy(resourcePolicy);
      assertOfficeFileSize(file.size, resourcePolicy);
      await assertOoxmlFileIsNotEncrypted(file, kind, documentSession.signal);
      if (resourcePolicy?.timeoutMs !== undefined) {
        timeoutId = setTimeout(() => {
          documentSession.abort(
            new OfficeResourceLimitError(
              'PARSE_TIMEOUT',
              'Office 文件解析超过宿主配置的时限',
              { limit: resourcePolicy.timeoutMs },
            ),
          );
        }, resourcePolicy.timeoutMs);
      }
      if (enablePartial) {
        const sourceFactory = await loadOfficeSourcePreviewFactory(kind);
        const isOoxml = kind === 'docx' || kind === 'xlsx' || kind === 'pptx';
        if (sourceFactory && isOoxml && workerMode !== 'never') {
          workerSourceClient = new WorkerSourceClient(
            documentSession.id,
            options.workerFactory,
          );
          unregisterWorkerSource = documentSession.register({
            dispose: () => workerSourceClient?.dispose(),
          });
        }
        const sourceContext = {
          documentSession,
          emitProgress,
          emitPartial: emitSourcePreviewPartial,
          resourcePolicy,
          workerSourceClient,
        };
        let sourceHandle: OfficeFileViewerPreviewHandle | undefined;
        try {
          sourceHandle = await sourceFactory?.(file, sourceContext);
        } catch (error) {
          if (
            workerMode !== 'auto' ||
            !workerSourceClient ||
            !isWorkerStartupError(error)
          ) {
            throw error;
          }
          await workerSourceClient.dispose();
          unregisterWorkerSource?.();
          unregisterWorkerSource = undefined;
          workerSourceClient = undefined;
          sourceHandle = await sourceFactory?.(file, {
            documentSession,
            emitProgress,
            emitPartial: emitSourcePreviewPartial,
            resourcePolicy,
          });
        }
        if (sourceHandle) {
          partialResult = sourceHandle;
          ownershipTransferred = true;
          status = 'completed';
          return sourceHandle;
        }
        if (workerSourceClient) {
          await workerSourceClient.dispose();
          unregisterWorkerSource?.();
          unregisterWorkerSource = undefined;
          workerSourceClient = undefined;
        }
      }

      // 区间输入必须交付 Source，不能为小文件或启动失败悄悄读取全文。
      if (isOfficeRangeInput(file))
        throw new Error('Office 区间输入未交付按需预览源');
      const adapterFactory = await loadOfficeSessionAdapterFactory(kind);
      sessionAdapter = adapterFactory({
        file,
        kind,
        enablePartial,
        documentSession,
        emitProgress,
        emitPartial,
      });
      documentSession.register({
        dispose: () => sessionAdapter?.dispose(),
      });

      const isOoxml = kind === 'docx' || kind === 'xlsx' || kind === 'pptx';
      const runtimeMode =
        workerMode === 'auto' &&
        isOoxml &&
        file.size < OFFICE_LARGE_FILE_THRESHOLDS.ooxmlCompressedBytes
          ? 'never'
          : workerMode;
      runtime = createRuntime(runtimeMode, kind, options.workerFactory);
      if (runtime instanceof WorkerRuntime) {
        try {
          await runtime.run(
            file,
            kind,
            {
              documentSessionId: documentSession.id,
              signal: documentSession.signal,
              resourcePolicy,
            },
            sessionAdapter.sink,
          );
        } catch (error) {
          if (runtimeMode !== 'auto' || !isWorkerStartupError(error))
            throw error;
          runtime.dispose();
          runtime = new MainThreadRuntime();
          await runtime.run(
            file,
            kind,
            {
              documentSessionId: documentSession.id,
              signal: documentSession.signal,
              resourcePolicy,
            },
            sessionAdapter.sink,
          );
        }
      } else {
        await runtime.run(
          file,
          kind,
          {
            documentSessionId: documentSession.id,
            signal: documentSession.signal,
            resourcePolicy,
          },
          sessionAdapter.sink,
        );
      }
      const handle = await sessionAdapter.finish();
      status = 'completed';
      ownershipTransferred = true;
      return handle;
    } catch (error) {
      // 清理会触发内部 AbortSignal，必须先保存真实失败原因，避免资源回收覆盖解析错误。
      const abortReason = documentSession.signal.aborted
        ? documentSession.signal.reason
        : undefined;
      const failure = abortReason ?? error;
      const cancelled =
        failure instanceof Error && failure.name === 'AbortError';
      if (cancelled) {
        status = 'cancelled';
      } else {
        status = 'failed';
        const recoveredPartial = enablePartial
          ? await sessionAdapter?.recoverPartial()
          : undefined;
        if (recoveredPartial) {
          partialResult = recoveredPartial;
          ownershipTransferred = true;
        } else if (enablePartial && partialResult?.mode === 'source') {
          // Source 工厂在首次增量输出前已经转移会话，失败时保留可展示快照。
          ownershipTransferred = true;
        }
      }
      if (!ownershipTransferred) await documentSession.dispose();
      if (cancelled) throw failure;
      if (isOfficeSourceError(failure)) throw failure;
      throw normalizeOfficeFileViewerError(failure, {
        stage: 'parsing',
        previewKind: kind,
        fileName: file.name,
      });
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      runtime?.dispose();
      runtime = undefined;
    }
  };

  const result = run();
  return {
    result,
    get status() {
      return status;
    },
    get partialResult() {
      return partialResult;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribePartial(listener) {
      partialListeners.add(listener);
      return () => partialListeners.delete(listener);
    },
    cancel() {
      if (
        status === 'completed' ||
        status === 'cancelled' ||
        status === 'failed'
      ) {
        return;
      }
      documentSession.abort();
      runtime?.dispose();
    },
    dispose() {
      if (status === 'starting' || status === 'running') {
        documentSession.abort();
        runtime?.dispose();
        void documentSession.dispose();
      }
      listeners.clear();
      partialListeners.clear();
    },
  };
}

/** 创建单文件解析会话，统一管理运行时、进度、取消和结果资源。 */
export function createOfficeParseSession(
  file: File,
  options: OfficeParseOptions = {},
): OfficeParseSession<ParsedOfficeFile> {
  const kind = tryDetectPreviewKind(file.name);
  if (!kind) {
    throw new OfficeFileViewerError(
      'UNSUPPORTED_FILE_TYPE',
      '暂不支持该文件格式',
      { stage: 'format', fileName: file.name },
    );
  }
  const internalSession = createParseSession(
    file,
    kind,
    options,
    false,
    createOfficeDocumentSession(),
  );
  return {
    result: internalSession.result.then((preview) => {
      if (preview.mode !== 'materialized') {
        throw new Error('公共解析 API 不能返回按需预览源');
      }
      return preview.model;
    }),
    get status() {
      return internalSession.status;
    },
    subscribe: (listener) => internalSession.subscribe(listener),
    cancel: () => internalSession.cancel(),
    dispose: () => internalSession.dispose(),
  };
}

/** 创建仅供 OfficeFileViewer 使用的渐进解析会话。 */
export function createOfficeFileViewerParseSession(
  file: OfficeInput,
  options: OfficeParseOptions = {},
  documentSession?: OfficeDocumentSession,
): OfficeFileViewerParseSession {
  const kind = isOfficeRangeInput(file)
    ? file.previewKind
    : tryDetectPreviewKind(file.name);
  if (!kind) {
    throw new OfficeFileViewerError(
      'UNSUPPORTED_FILE_TYPE',
      '暂不支持该文件格式',
      { stage: 'format', fileName: file.name },
    );
  }
  return createParseSession(
    file,
    kind,
    options,
    true,
    documentSession ?? createOfficeDocumentSession(),
  );
}
