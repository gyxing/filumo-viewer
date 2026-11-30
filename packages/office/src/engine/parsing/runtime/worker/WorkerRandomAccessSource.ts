import { abortError, FilumoError } from '@filumo/core';
import type { OfficeRangeInput } from '../../../io/OfficeInput';
import { deserializeParseError } from '../../protocol/errors';
import type {
  SourceRangeRequest,
  SourceRangeResponse,
  WorkerRangeDescriptor,
} from '../../protocol/messages';
import {
  OFFICE_RANGE_CHUNK_BYTES,
  OFFICE_RANGE_CONCURRENCY,
} from '../../protocol/rangeLimits';
import { OFFICE_PARSER_PROTOCOL_VERSION } from '../../protocol/version';

interface PendingRead {
  offset: number;
  length: number;
  resolve(bytes: Uint8Array): void;
  reject(error: unknown): void;
  cleanup(): void;
}

/** Worker 通过有界消息访问主线程来源，队列限制整个实例的区间并发。 */
export class WorkerRandomAccessSource implements OfficeRangeInput {
  readonly kind = 'range';
  readonly name: string;
  readonly mimeType?: string;
  readonly previewKind: WorkerRangeDescriptor['previewKind'];
  readonly size: number;
  private sequence = 0;
  private closed = false;
  private readonly pending = new Map<number, PendingRead>();
  private readonly running = new Set<number>();
  private queue: number[] = [];
  constructor(
    private readonly descriptor: WorkerRangeDescriptor,
    private readonly taskId: string,
    private readonly documentSessionId: string,
    private readonly post: (message: SourceRangeRequest) => void,
    private readonly lifetime: AbortSignal,
  ) {
    this.name = descriptor.name;
    this.size = descriptor.size;
    this.mimeType = descriptor.mimeType;
    this.previewKind = descriptor.previewKind;
    lifetime.addEventListener('abort', this.abort, { once: true });
    if (lifetime.aborted) this.abort();
  }
  async read(
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    if (this.closed) throw this.lifetime.reason ?? abortError();
    if (
      ![offset, length, offset + length].every(Number.isSafeInteger) ||
      offset < 0 ||
      length < 0 ||
      offset + length > this.size
    )
      throw new FilumoError('INVALID_RANGE', 'Worker 来源读取范围无效');
    const controller = new AbortController();
    const cancel = () => controller.abort(signal?.reason ?? abortError());
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const result = new Uint8Array(length);
    let cursor = 0;
    try {
      // 单次逻辑读取拆分为 256 KiB；多个读取共享四个实际通信槽。
      await Promise.all(
        Array.from(
          {
            length: Math.min(
              OFFICE_RANGE_CONCURRENCY,
              Math.ceil(length / OFFICE_RANGE_CHUNK_BYTES),
            ),
          },
          async () => {
            while (cursor < length) {
              const start = cursor,
                take = Math.min(OFFICE_RANGE_CHUNK_BYTES, length - start);
              cursor += take;
              const bytes = await this.request(
                offset + start,
                take,
                controller.signal,
              );
              result.set(bytes, start);
            }
          },
        ),
      );
      if (controller.signal.aborted) throw controller.signal.reason;
      return result;
    } catch (error) {
      controller.abort(error);
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
  private request(
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const readId = ++this.sequence;
      const cancel = () => {
        if (this.running.has(readId))
          this.post({ ...this.identity(readId), type: 'source-read-cancel' });
        this.finish(readId, undefined, signal.reason ?? abortError());
      };
      this.pending.set(readId, {
        offset,
        length,
        resolve,
        reject,
        cleanup: () => signal.removeEventListener('abort', cancel),
      });
      signal.addEventListener('abort', cancel, { once: true });
      if (this.closed || signal.aborted) {
        cancel();
        return;
      }
      this.queue.push(readId);
      this.drain();
    });
  }
  private identity(readId: number) {
    return {
      version: OFFICE_PARSER_PROTOCOL_VERSION,
      taskId: this.taskId,
      documentSessionId: this.documentSessionId,
      sourceId: this.descriptor.sourceId,
      readId,
    };
  }
  private drain() {
    while (
      !this.closed &&
      this.running.size < OFFICE_RANGE_CONCURRENCY &&
      this.queue.length
    ) {
      const readId = this.queue.shift()!;
      const pending = this.pending.get(readId);
      if (!pending) continue;
      this.running.add(readId);
      this.post({
        ...this.identity(readId),
        type: 'source-read',
        offset: pending.offset,
        length: pending.length,
      });
    }
  }
  accept(message: SourceRangeResponse): void {
    if (
      this.closed ||
      message.version !== OFFICE_PARSER_PROTOCOL_VERSION ||
      message.taskId !== this.taskId ||
      message.documentSessionId !== this.documentSessionId ||
      message.sourceId !== this.descriptor.sourceId
    )
      return;
    const pending = this.pending.get(message.readId);
    if (!pending) return;
    const error = message.error
      ? deserializeParseError(message.error)
      : !(message.bytes instanceof Uint8Array) ||
        message.bytes.length !== pending.length
      ? new FilumoError('INVALID_RANGE', 'Worker 区间回复不完整')
      : undefined;
    this.finish(message.readId, message.bytes, error);
  }
  private finish(readId: number, bytes?: Uint8Array, error?: unknown) {
    const pending = this.pending.get(readId);
    if (!pending) return;
    this.pending.delete(readId);
    this.running.delete(readId);
    pending.cleanup();
    this.queue = this.queue.filter((id) => id !== readId);
    if (error !== undefined) pending.reject(error);
    else pending.resolve(bytes!);
    this.drain();
  }
  private readonly abort = () => {
    void this.close();
  };
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.removeEventListener('abort', this.abort);
    for (const readId of [...this.pending.keys()]) {
      if (this.running.has(readId))
        this.post({ ...this.identity(readId), type: 'source-read-cancel' });
      this.finish(readId, undefined, this.lifetime.reason ?? abortError());
    }
    this.queue = [];
  }
}
