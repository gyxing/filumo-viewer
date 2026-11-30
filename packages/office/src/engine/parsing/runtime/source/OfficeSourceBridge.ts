import { abortError, FilumoError } from '@filumo/core';
import type { OfficeRangeInput } from '../../../io/OfficeInput';
import { serializeParseError } from '../../protocol/errors';
import type {
  SourceRangeIdentity,
  SourceRangeRequest,
  SourceRangeResponse,
  WorkerRangeDescriptor,
  WorkerToMainMessage,
} from '../../protocol/messages';
import {
  OFFICE_RANGE_CHUNK_BYTES,
  OFFICE_RANGE_CONCURRENCY,
} from '../../protocol/rangeLimits';
import { OFFICE_PARSER_PROTOCOL_VERSION } from '../../protocol/version';

/** 主线程保留来源、鉴权和缓存，仅向当前 Worker 交付独立字节副本。 */
export class OfficeSourceBridge {
  private readonly pending = new Map<number, AbortController>();
  private closed = false;
  readonly descriptor: WorkerRangeDescriptor;
  constructor(
    private readonly input: OfficeRangeInput,
    private readonly identity: Pick<
      SourceRangeIdentity,
      'taskId' | 'documentSessionId'
    >,
    private readonly post: (
      message: SourceRangeResponse,
      transfer?: Transferable[],
    ) => void,
  ) {
    this.descriptor = {
      kind: 'range',
      sourceId: identity.taskId + ':input',
      name: input.name,
      size: input.size,
      mimeType: input.mimeType,
      previewKind: input.previewKind,
    };
  }
  handle(message: WorkerToMainMessage): boolean {
    if (message.type !== 'source-read' && message.type !== 'source-read-cancel')
      return false;
    if (
      this.closed ||
      message.version !== OFFICE_PARSER_PROTOCOL_VERSION ||
      message.taskId !== this.identity.taskId ||
      message.documentSessionId !== this.identity.documentSessionId ||
      message.sourceId !== this.descriptor.sourceId
    )
      return true;
    if (message.type === 'source-read-cancel') {
      const pending = this.pending.get(message.readId);
      this.pending.delete(message.readId);
      pending?.abort(abortError());
    } else void this.read(message);
    return true;
  }
  private async read(
    message: Extract<SourceRangeRequest, { type: 'source-read' }>,
  ) {
    const controller = new AbortController();
    let response: SourceRangeResponse;
    try {
      if (
        ![
          message.readId,
          message.offset,
          message.length,
          message.offset + message.length,
        ].every(Number.isSafeInteger) ||
        message.readId <= 0 ||
        message.offset < 0 ||
        message.length < 0 ||
        message.length > OFFICE_RANGE_CHUNK_BYTES ||
        message.offset + message.length > this.input.size
      )
        throw new FilumoError('INVALID_RANGE', 'Office Worker 请求的区间无效');
      if (
        this.pending.has(message.readId) ||
        this.pending.size >= OFFICE_RANGE_CONCURRENCY
      )
        throw new FilumoError(
          'WORKER_RANGE_BUSY',
          'Office Worker 区间并发超过限制',
        );
      this.pending.set(message.readId, controller);
      const bytes = await this.input.read(
        message.offset,
        message.length,
        controller.signal,
      );
      if (bytes.length !== message.length)
        throw new FilumoError('INVALID_RANGE', 'Office Worker 区间数据不完整');
      // 传输专用副本，绝不能移交 Core 缓存的底层 ArrayBuffer。
      response = {
        ...message,
        type: 'source-read-result',
        bytes: Uint8Array.from(bytes),
      };
    } catch (error) {
      response = {
        ...message,
        type: 'source-read-result',
        error: serializeParseError(error, { format: this.input.previewKind }),
      };
    } finally {
      if (this.pending.get(message.readId) === controller)
        this.pending.delete(message.readId);
    }
    if (!this.closed && !controller.signal.aborted)
      this.post(
        response,
        response.bytes ? [response.bytes.buffer as ArrayBuffer] : [],
      );
  }
  /** 只取消本代理的等待，不提前关闭会话持有的根来源。 */
  dispose() {
    if (this.closed) return;
    this.closed = true;
    for (const controller of this.pending.values())
      controller.abort(abortError());
    this.pending.clear();
  }
}
