import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { zipFixture } from '../fixtures/public/archive/samples.mjs';
import { officeRangeFiles } from '../fixtures/public/office-range/samples.mjs';

const main = await build({
  entryPoints: [
    'packages/office/src/engine/parsing/runtime/source/WorkerSourceClient.ts',
  ],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
  alias: { '@filumo/core': resolve('packages/core/src/index.ts') },
});
const { WorkerSourceClient } = await import(
  'data:text/javascript;base64,' +
    Buffer.from(
      main.outputFiles[0].text + '\n//# sourceURL=filumo-range-client.mjs',
    ).toString('base64')
);
const host = await build({
  entryPoints: [
    'packages/office/src/engine/parsing/runtime/worker/runOfficeParserWorker.ts',
  ],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent',
  alias: { '@filumo/core': resolve('packages/core/src/index.ts') },
});
const workerScript = `const {parentPort}=require('node:worker_threads');\n${host.outputFiles[0].text}\nmodule.exports.runOfficeParserWorker({postMessage:(data,transfer)=>parentPort.postMessage(data,transfer),addEventListener:(_type,listener)=>parentPort.on('message',data=>{if(data.fixtureCrash)throw new Error('fixture worker crash');listener({data});})});\n//# sourceURL=filumo-range-worker.cjs`;

/** 仅适配 Worker API，跨线程克隆和真实 Office 解析均使用实际实现。 */
class BrowserWorker {
  worker = new Worker(workerScript, { eval: true });
  listeners = new Map();
  messages = [];
  constructor() {
    this.worker.on('message', (message) => this.messages.push(message));
  }
  addEventListener(type, listener) {
    const wrapped =
      type === 'message' ? (data) => listener({ data }) : listener;
    this.listeners.set(listener, wrapped);
    this.worker.on(type, wrapped);
  }
  removeEventListener(type, listener) {
    const wrapped = this.listeners.get(listener);
    if (wrapped) this.worker.off(type, wrapped);
    this.listeners.delete(listener);
  }
  postMessage(data, transfer) {
    this.worker.postMessage(data, transfer);
  }
  terminate() {
    void this.worker.terminate();
  }
}

for (const compressed of [false, true])
  for (const kind of ['docx', 'xlsx', 'pptx']) {
    test(
      (compressed ? '压缩' : '未压缩') +
        '真实 Worker 通过区间代理读取小 ' +
        kind +
        '，缓存保持可读',
      { timeout: 8000 },
      async () => {
        const bytes = Uint8Array.from(
          zipFixture(officeRangeFiles(kind), compressed),
        );
        let reads = 0,
          largest = 0;
        const input = {
          kind: 'range',
          name: 'sample.' + kind,
          size: bytes.length,
          previewKind: kind,
          async read(offset, length) {
            reads++;
            largest = Math.max(largest, length);
            return bytes.slice(offset, offset + length);
          },
          async close() {},
        };
        const client = new WorkerSourceClient(
          'worker-range-' + kind,
          () => new BrowserWorker(),
        );
        let latest;
        const listeners = new Set();
        const stop = client.subscribe((value) => {
          latest = value;
          for (const listener of listeners) listener();
        });
        try {
          const outcome = await client.openSource(input, kind).then(
            (value) => ({ value }),
            (error) => ({ error }),
          );
          assert.equal(outcome.error?.message, undefined);
          assert.equal(outcome.value.available, true);
          latest ??= outcome.value.source;
          if (kind === 'xlsx') {
            const data = await client.request('get-range', {
              sheetId: latest.snapshot.sheets[0].id,
              range: { startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 },
            });
            assert.match(JSON.stringify(data), /Range sample/);
          } else if (kind === 'pptx')
            assert.match(
              JSON.stringify(await client.request('get-slide', { index: 0 })),
              /Range sample/,
            );
          else {
            const batch = await new Promise((resolve) => {
              const check = () => {
                if (latest.measurementBatch) {
                  listeners.delete(check);
                  resolve(latest.measurementBatch);
                }
              };
              listeners.add(check);
              check();
            });
            assert.match(JSON.stringify(batch), /Range sample/);
          }
          assert.ok(reads > 0);
          assert.ok(largest <= 256 * 1024);
          assert.equal(bytes.byteLength, input.size);
          assert.deepEqual(
            Array.from(bytes.subarray(0, 4)),
            [0x50, 0x4b, 3, 4],
          );
        } finally {
          stop();
          await client.dispose();
        }
      },
    );
  }

test(
  '取消 Source 打开时及时拒绝跨线程区间等待',
  { timeout: 8000 },
  async () => {
    let started;
    const reading = new Promise((resolve) => {
      started = resolve;
    });
    const input = {
      kind: 'range',
      name: 'cancel.xlsx',
      previewKind: 'xlsx',
      size: 1024,
      read(_offset, _length, signal) {
        started();
        return new Promise((_resolve, reject) => {
          if (signal.aborted) reject(signal.reason);
          else
            signal.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            });
        });
      },
      async close() {},
    };
    const worker = new BrowserWorker();
    const client = new WorkerSourceClient('worker-cancel', () => worker);
    const abort = new AbortController();
    try {
      const opening = client.openSource(input, 'xlsx', undefined, {
        signal: abort.signal,
      });
      await Promise.race([reading, opening.catch(() => undefined)]);
      abort.abort();
      await assert.rejects(opening, { name: 'AbortError' });
    } finally {
      await client.dispose();
      assert.ok(
        worker.messages.some((message) => message.type === 'source-disposed'),
      );
    }
  },
);

test('不兼容 Worker 在握手阶段明确拒绝，而非等待就绪超时', async () => {
  const worker = {
    addEventListener(type, listener) {
      if (type === 'message')
        queueMicrotask(() =>
          listener({ data: { type: 'worker-ready', version: 0 } }),
        );
    },
    removeEventListener() {},
    postMessage() {},
    terminate() {},
  };
  const client = new WorkerSourceClient('mismatch', () => worker, 30);
  try {
    await assert.rejects(
      client.openSource(new File(['x'], 'x.docx'), 'docx'),
      (error) =>
        error.code === 'WORKER_STARTUP_FAILED' && /协议/.test(error.message),
    );
  } finally {
    await client.dispose();
  }
});

test(
  '大型中央目录跨分片读取，通信不超限且来源缓冲不被移交',
  { timeout: 8000 },
  async () => {
    const files = officeRangeFiles('xlsx');
    for (let index = 0; index < 6000; index++)
      files['unused/entry-' + index + '.bin'] = '';
    const bytes = Uint8Array.from(zipFixture(files));
    let maximum = 0;
    const input = {
      kind: 'range',
      name: 'many.xlsx',
      previewKind: 'xlsx',
      size: bytes.length,
      async read(offset, length) {
        maximum = Math.max(maximum, length);
        return bytes.subarray(offset, offset + length);
      },
      async close() {},
    };
    const client = new WorkerSourceClient(
      'worker-chunks',
      () => new BrowserWorker(),
    );
    try {
      const opened = await client.openSource(input, 'xlsx');
      assert.equal(opened.available, true);
      assert.equal(opened.source.snapshot.sheets[0].name, 'Range sheet');
      assert.equal(maximum, 256 * 1024);
      assert.equal(bytes.byteLength, input.size);
    } finally {
      await client.dispose();
    }
  },
);

test(
  '真实 Worker 崩溃会拒绝打开任务并取消主线程区间读取',
  { timeout: 8000 },
  async () => {
    let started,
      cancelled = false;
    const reading = new Promise((resolve) => {
      started = resolve;
    });
    const input = {
      kind: 'range',
      name: 'crash.xlsx',
      previewKind: 'xlsx',
      size: 1024,
      read(_offset, _length, signal) {
        started();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              cancelled = true;
              reject(signal.reason);
            },
            { once: true },
          ),
        );
      },
      async close() {},
    };
    const worker = new BrowserWorker();
    const client = new WorkerSourceClient('worker-crash', () => worker);
    try {
      const opening = client.openSource(input, 'xlsx');
      await reading;
      worker.postMessage({ fixtureCrash: true });
      await assert.rejects(opening, { code: 'WORKER_RUNTIME_CRASH' });
      assert.equal(cancelled, true);
    } finally {
      await client.dispose();
    }
  },
);
