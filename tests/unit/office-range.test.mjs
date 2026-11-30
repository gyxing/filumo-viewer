import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { zipFixture } from '../fixtures/public/archive/samples.mjs';
import { officeRangeFiles } from '../fixtures/public/office-range/samples.mjs';

const built = await build({
  stdin: {
    contents: `export {office} from './packages/office/src/descriptor';
    export {archive} from './packages/archive/src/descriptor';
    export {createDocumentController,createSession} from './packages/core/src/index';
    export {openOfficeArchive} from './packages/office/src/engine/ooxml/archive';
    export {openOffice} from './packages/office/src/runtime/openOffice';
    export {OfficeLinkService} from './packages/office/src/services/OfficeLinkService';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
  alias: {
    '@filumo/core': resolve('packages/core/src/index.ts'),
    '@filumo/dom': resolve('packages/dom/src/index.ts'),
  },
  plugins: [
    {
      name: 'no-views',
      setup(builder) {
        builder.onResolve(
          { filter: /(?:selectRenderer|view\/mountArchive)$/ },
          (args) => ({ path: args.path, external: true }),
        );
        builder.onLoad({ filter: /\.less$/ }, () => ({
          contents: '',
          loader: 'js',
        }));
      },
    },
  ],
});
const {
  office,
  archive,
  createDocumentController,
  createSession,
  openOfficeArchive,
  openOffice,
  OfficeLinkService,
} = await import(
  'data:text/javascript;base64,' +
    Buffer.from(
      built.outputFiles[0].text +
        '\n//# sourceURL=filumo-office-range-fixture.mjs',
    ).toString('base64')
);

function sourceFor(bytes, name) {
  const stats = { all: 0, ranges: 0, disposed: 0 };
  const reader = {
    length: bytes.length,
    async read(offset, length) {
      stats.ranges++;
      return bytes.slice(offset, offset + length);
    },
  };
  return {
    stats,
    source: {
      name,
      size: bytes.length,
      getRangeReader: async () => reader,
      readRange: (offset, length) => reader.read(offset, length),
      readBlob: async () => undefined,
      readAll: async () => {
        stats.all++;
        throw new Error('区间来源不应读取全文');
      },
      dispose: async () => {
        stats.disposed++;
      },
    },
  };
}

test('远程来源只在宿主链接回调需要时取得真实 File，保留事件契约', async () => {
  let reads = 0,
    received;
  const file = new File(['original'], 'original.docx');
  const links = new OfficeLinkService({
    document: {},
    kind: 'docx',
    resolveFile: async () => {
      reads++;
      return file;
    },
    onActivate(event) {
      received = event.file;
      event.preventDefault();
    },
  });
  assert.equal(reads, 0);
  try {
    await links.open({
      hyperlink: { target: 'https://example.test/' },
      source: { type: 'text', id: 'link' },
    });
    assert.equal(received, file);
    assert.equal(reads, 1);
  } finally {
    links.dispose();
  }
});

test('普通匿名 ZIP 不被 Office 抢占，探测不读取全文或释放根来源', async () => {
  const { source, stats } = sourceFor(zipFixture(), 'download');
  assert.equal(
    await office().document.detect(source, new AbortController().signal),
    false,
  );
  assert.equal(stats.all, 0);
  assert.equal(stats.disposed, 0);
});

test('链接原件读取失败通过操作错误回调交付，不触发宿主激活事件', async () => {
  const failure = new Error('原件读取失败');
  let received,
    activated = false;
  const links = new OfficeLinkService({
    document: {},
    kind: 'docx',
    resolveFile: async () => {
      throw failure;
    },
    onActivate() {
      activated = true;
    },
    onError(error) {
      received = error;
    },
  });
  try {
    const outcome = await links
      .open({
        hyperlink: { target: 'https://example.test/' },
        source: { type: 'text', id: 'link' },
      })
      .then(
        () => ({}),
        (error) => ({ error }),
      );
    assert.equal(outcome.error, undefined);
    assert.equal(received, failure);
    assert.equal(activated, false);
  } finally {
    links.dispose();
  }
});

test('仅提供 getRangeReader 的自定义来源仍能识别匿名 Office', async () => {
  const { source, stats } = sourceFor(
    zipFixture(officeRangeFiles('xlsx')),
    'download',
  );
  delete source.readRange;
  const result = await office()
    .document.detect(source, new AbortController().signal)
    .then(
      (matched) => ({ matched }),
      (error) => ({ error }),
    );
  assert.equal(result.error?.message, undefined);
  assert.equal(result.matched, true);
  assert.equal(stats.all, 0);
});

test('Office 大小策略在匿名容器探测前生效', async () => {
  const { source, stats } = sourceFor(
    zipFixture(officeRangeFiles('xlsx')),
    'download',
  );
  await assert.rejects(
    openOffice(
      source,
      {
        sessionId: 'limit',
        signal: new AbortController().signal,
        reportProgress() {},
      },
      { worker: 'never', resourcePolicy: { maxFileBytes: source.size - 1 } },
    ),
    { code: 'FILE_SIZE_LIMIT_EXCEEDED' },
  );
  assert.equal(stats.ranges, 0);
  assert.equal(stats.all, 0);
});

test('Office 描述符在内容识别前执行自身的文件大小限制', async () => {
  const { source, stats } = sourceFor(
    zipFixture(officeRangeFiles('xlsx')),
    'download',
  );
  await assert.rejects(
    office({
      resourcePolicy: { maxFileBytes: source.size - 1 },
    }).document.detect(source, new AbortController().signal),
    { code: 'FILE_SIZE_LIMIT_EXCEEDED' },
  );
  assert.equal(stats.ranges, 0);
});

for (const code of ['SOURCE_CHANGED', 'DOWNLOAD_FAILED', 'INVALID_RANGE']) {
  test('区间解析保留来源错误码 ' + code, async () => {
    const { source } = sourceFor(
      zipFixture(officeRangeFiles('xlsx')),
      'sample.xlsx',
    );
    let calls = 0;
    source.getRangeReader = async () => ({
      length: source.size,
      read: async (offset, length) => {
        if (++calls > 1) {
          const error = new Error('来源读取失败');
          error.code = code;
          throw error;
        }
        return new Uint8Array(length);
      },
    });
    await assert.rejects(
      openOffice(
        source,
        {
          sessionId: 'error-' + code,
          signal: new AbortController().signal,
          reportProgress() {},
        },
        { worker: 'never' },
      ),
      { code },
    );
  });
}

test('无后缀 Office 在反向注册顺序下仍优先于普通归档', async () => {
  for (const factories of [
    [archive, office],
    [office, archive],
  ]) {
    const { source, stats } = sourceFor(
      zipFixture(officeRangeFiles('xlsx')),
      'download',
    );
    const plugins = factories.map((factory) => ({
      ...factory().document,
      load: async () => ({
        open: async (source, context) =>
          createSession({ ...context, source, format: 'fixture', data: {} }),
      }),
    }));
    const controller = createDocumentController({ plugins });
    try {
      await controller.open(() => source);
      assert.equal(controller.getSnapshot().pluginId, 'office');
      assert.equal(stats.all, 0);
    } finally {
      await controller.destroy();
    }
  }
});

test('自定义来源反复改变 MIME 时一次打开只重排一轮探测', async () => {
  let revision = 0,
    probes = 0;
  const source = {
    get mimeType() {
      return revision % 2 ? 'application/x-a' : 'application/x-b';
    },
    readAll: async () => new Uint8Array(),
    dispose: async () => {},
  };
  const plugin = {
    id: 'changing',
    protocolVersion: 1,
    extensions: [],
    mimeTypes: [],
    detect: async () => {
      revision++;
      probes++;
      return false;
    },
    detectFallback: async () => {
      revision++;
      return false;
    },
    load: async () => {
      throw new Error('不应加载驱动');
    },
  };
  const controller = createDocumentController({ plugins: [plugin] });
  try {
    await assert.rejects(
      controller.open(() => source),
      { code: 'UNSUPPORTED_FORMAT' },
    );
    assert.equal(probes, 2);
  } finally {
    await controller.destroy();
  }
});

test('Office ZIP Reader 通过随机来源读取真实条目', async () => {
  const bytes = zipFixture({ 'readme.txt': 'Range sample' });
  const input = {
    size: bytes.length,
    read: async (offset, length) => bytes.slice(offset, offset + length),
    close: async () => {},
  };
  const outcome = await openOfficeArchive(input).then(
    (reader) => ({ reader }),
    (error) => ({ error }),
  );
  assert.equal(outcome.error?.message, undefined);
  try {
    assert.equal(await outcome.reader.readText('readme.txt'), 'Range sample');
  } finally {
    await outcome.reader.close();
  }
});

for (const compressed of [false, true])
  for (const kind of ['docx', 'xlsx', 'pptx']) {
    test(
      (compressed ? '压缩' : '未压缩') +
        '远程小 ' +
        kind +
        ' 使用真实 Source 且不物化全文',
      { timeout: 5000 },
      async () => {
        const { source, stats } = sourceFor(
          zipFixture(officeRangeFiles(kind), compressed),
          'sample.' + kind,
        );
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 3500);
        let session;
        try {
          const outcome = await openOffice(
            source,
            {
              sessionId: 'range-' + kind,
              signal: abort.signal,
              reportProgress() {},
            },
            { worker: 'never' },
          ).then(
            (session) => ({ session }),
            (error) => ({ error }),
          );
          assert.equal(outcome.error?.message, undefined);
          session = outcome.session;
          assert.equal(session.data.preview.mode, 'source');
          assert.equal(session.getSnapshot().format, kind);
          const preview = session.data.preview.source;
          if (kind === 'xlsx') {
            const id = preview.getSnapshot().sheets[0].id;
            const content = await preview.getRange(
              id,
              { startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 },
              abort.signal,
            );
            assert.match(JSON.stringify(content), /Range sample/);
          } else if (kind === 'pptx') {
            assert.match(
              JSON.stringify(await preview.getSlide(0, abort.signal)),
              /Range sample/,
            );
          } else {
            let stop = () => {};
            const batch = await new Promise((resolve) => {
              const inspect = () => {
                const value = preview.getMeasurementBatch();
                if (value) {
                  stop();
                  resolve(value);
                }
              };
              stop = preview.subscribe(inspect);
              inspect();
            });
            assert.match(JSON.stringify(batch.blocks), /Range sample/);
            stop();
          }
          assert.equal(stats.all, 0);
          assert.ok(stats.ranges > 0);
        } finally {
          clearTimeout(timer);
          await session?.dispose();
          if (!session) await source.dispose();
        }
        assert.equal(stats.disposed, 1);
      },
    );
  }
