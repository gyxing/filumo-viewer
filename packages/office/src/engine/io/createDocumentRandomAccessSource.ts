import type { DocumentRangeReader } from '@filumo/core';
import { abortError, FilumoError, throwIfAborted } from '@filumo/core';
import type { RandomAccessSource } from './RandomAccessSource';

/** 适配来源租约；关闭本地读取句柄，不提前销毁会话持有的原始来源。 */
export function createDocumentRandomAccessSource(
  reader: DocumentRangeReader,
  lifetime: AbortSignal,
): RandomAccessSource {
  const closed = new AbortController();
  return {
    size: reader.length,
    read(offset, length, signal) {
      if (
        ![offset, length, offset + length].every(Number.isSafeInteger) ||
        offset < 0 ||
        length < 0 ||
        offset + length > reader.length
      )
        return Promise.reject(
          new FilumoError('INVALID_RANGE', 'Office 来源读取范围无效'),
        );
      return new Promise<Uint8Array>((resolve, reject) => {
        const controller = new AbortController();
        const signals = [lifetime, closed.signal, ...(signal ? [signal] : [])];
        const subscriptions: (() => void)[] = [];
        const cleanup = () => {
          for (const release of subscriptions) release();
          subscriptions.length = 0;
        };
        const abort = () => {
          const reason =
            signals.find((item) => item.aborted)?.reason ?? abortError();
          controller.abort(reason);
          cleanup();
          reject(reason);
        };
        for (const item of signals) {
          item.addEventListener('abort', abort, { once: true });
          subscriptions.push(() => item.removeEventListener('abort', abort));
        }
        if (signals.some((item) => item.aborted)) {
          abort();
          return;
        }
        Promise.resolve()
          .then(() => reader.read(offset, length, controller.signal))
          .then((bytes) => {
            throwIfAborted(controller.signal);
            if (bytes.length !== length)
              throw new FilumoError(
                'INVALID_RANGE',
                'Office 来源区间数据不完整',
              );
            resolve(bytes);
          })
          .catch(reject)
          .finally(cleanup);
      });
    },
    async close() {
      closed.abort(abortError());
    },
  };
}
