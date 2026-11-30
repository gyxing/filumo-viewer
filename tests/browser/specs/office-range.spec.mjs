import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { zipFixture } from '../../fixtures/public/archive/samples.mjs';
import { officeRangeFiles } from '../../fixtures/public/office-range/samples.mjs';

let server, url, script, worker;
const samples = new Map();
const requests = new Map();

test.beforeAll(async () => {
  const result = await build({
    entryPoints: ['tests/browser/fixtures/office-range.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    logLevel: 'silent',
  });
  script = result.outputFiles[0].text;
  worker = await readFile('packages/viewer/dist/modules/office/worker.js');
  samples.set('compressed-xlsx', zipFixture(officeRangeFiles('xlsx'), true));
  for (const kind of ['docx', 'xlsx', 'pptx'])
    samples.set(
      kind,
      zipFixture({
        ...officeRangeFiles(kind),
        'unused/padding.bin': Buffer.alloc(2 * 1024 * 1024),
      }),
    );
  server = createServer((request, response) => {
    const target = new URL(request.url, 'http://localhost');
    if (target.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<!doctype html><div id="host"></div>');
      return;
    }
    if (target.pathname === '/office-worker.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' });
      response.end(worker);
      return;
    }
    if (!target.pathname.startsWith('/files/')) {
      response.writeHead(404);
      response.end();
      return;
    }
    const id = target.searchParams.get('id'),
      mode = target.searchParams.get('mode');
    const records = requests.get(id) ?? [];
    requests.set(id, records);
    const record = {
      range: request.headers.range,
      auth: request.headers['x-preview-auth'],
      bytes: 0,
    };
    records.push(record);
    if (mode === 'unauthorized' || record.auth !== 'fixture') {
      response.writeHead(401);
      response.end();
      return;
    }
    const sampleKind = target.pathname.split('/').pop();
    const bytes = samples.get(
      mode === 'compressed' ? 'compressed-' + sampleKind : sampleKind,
    );
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      ETag: mode === 'changed' && records.length > 1 ? '"v2"' : '"v1"',
    };
    const match = record.range?.match(/^bytes=(\d+)-(\d+)$/);
    if (mode === 'full' || !match) {
      record.bytes = bytes.length;
      response.writeHead(200, { ...headers, 'Content-Length': bytes.length });
      response.end(bytes);
      return;
    }
    const start = Number(match[1]),
      end = Math.min(Number(match[2]), bytes.length - 1);
    const data = bytes.subarray(start, end + 1);
    record.bytes = data.length;
    response.writeHead(206, {
      ...headers,
      'Content-Length': data.length,
      'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
    });
    response.end(data);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
});
test.beforeEach(async ({ page }) => {
  await page.goto(url);
  await page.addScriptTag({ content: script });
});

for (const kind of ['docx', 'xlsx', 'pptx'])
  for (const worker of ['never', 'always']) {
    test(`统一包通过 HTTP Range 和 ${worker} 模式显示 ${kind}`, async ({
      page,
    }) => {
      const id = kind + '-' + worker;
      const result = await page.evaluate(
        ({ kind, worker, id }) =>
          window.officeRange.open(kind, 'range', worker, id),
        { kind, worker, id },
      );
      expect(result.status).toBe('ready');
      expect(result.errors).toEqual([]);
      expect(result.mode).toBe('source');
      const article =
        kind === 'docx'
          ? page.locator('.office-file-docx-page-frame__article')
          : page.locator('.filumo-document-mount');
      await expect(
        article.getByText('Range sample', { exact: true }).first(),
      ).toBeVisible();
      const records = requests.get(id);
      expect(records.length).toBeGreaterThan(0);
      expect(
        records.every((record) => record.range && record.auth === 'fixture'),
      ).toBe(true);
      expect(
        records.reduce((sum, record) => sum + record.bytes, 0),
      ).toBeLessThan(samples.get(kind).length);
      expect(result.workerStarts).toBe(worker === 'always' ? 1 : 0);
      await page.evaluate(() => window.officeRange.destroy());
      await expect(page.locator('.filumo-viewer')).toHaveCount(0);
    });
  }

test('忽略 Range 的 200 响应只下载一次并仍可预览', async ({ page }) => {
  const result = await page.evaluate(() =>
    window.officeRange.open('xlsx', 'full', 'never', 'full'),
  );
  expect(result.status).toBe('ready');
  await expect(
    page.getByText('Range sample', { exact: true }).first(),
  ).toBeVisible();
  expect(requests.get('full')).toHaveLength(1);
  await page.evaluate(() => window.officeRange.destroy());
});

test('真实浏览器 Worker 解析 DEFLATE 压缩的远程 Office', async ({ page }) => {
  const result = await page.evaluate(() =>
    window.officeRange.open('xlsx', 'compressed', 'always', 'compressed'),
  );
  expect(result.status).toBe('ready');
  expect(result.errors).toEqual([]);
  await expect(
    page.getByText('Range sample', { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() => window.officeRange.destroy());
});

test('鉴权失败与文件版本变化保留错误，不重试全文', async ({ page }) => {
  let result = await page.evaluate(() =>
    window.officeRange.open('xlsx', 'unauthorized', 'always', 'auth'),
  );
  expect(result.status).toBe('error');
  expect(result.errors[0].code).toBe('DOWNLOAD_FAILED');
  expect(requests.get('auth')).toHaveLength(1);
  await page.evaluate(() => window.officeRange.destroy());
  await page.goto(url);
  await page.addScriptTag({ content: script });
  result = await page.evaluate(() =>
    window.officeRange.open('xlsx', 'changed', 'always', 'changed'),
  );
  expect(result.status).toBe('error');
  expect(result.errors[0].code).toBe('SOURCE_CHANGED');
  expect(requests.get('changed').every((record) => record.range)).toBe(true);
  await page.evaluate(() => window.officeRange.destroy());
});

test('auto 模式启动失败后仍复用主线程区间来源', async ({ page }) => {
  const result = await page.evaluate(() =>
    window.officeRange.open('xlsx', 'range', 'auto', 'fallback', true),
  );
  expect(result.status).toBe('ready');
  expect(result.mode).toBe('source');
  expect(result.workerStarts).toBe(1);
  await expect(
    page.getByText('Range sample', { exact: true }).first(),
  ).toBeVisible();
  expect(
    requests.get('fallback').reduce((sum, record) => sum + record.bytes, 0),
  ).toBeLessThan(samples.get('xlsx').length);
  await page.evaluate(() => window.officeRange.destroy());
});

test('宿主链接回调点击时才取得真实原件，首次预览保持区间读取', async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.officeRange.open('docx', 'range', 'always', 'link', false, true),
  );
  expect(result.status).toBe('ready');
  expect(requests.get('link').every((record) => record.range)).toBe(true);
  await page
    .locator('.office-file-docx-page-frame__article')
    .getByRole('link', { name: 'Range link' })
    .first()
    .click({ modifiers: ['Control'] });
  await expect
    .poll(() => page.evaluate(() => window.officeRange.metrics().originalFile))
    .toEqual({
      name: 'sample.docx',
      size: samples.get('docx').length,
      real: true,
    });
  expect(requests.get('link').filter((record) => !record.range)).toHaveLength(
    1,
  );
  expect(
    requests.get('link').every((record) => record.auth === 'fixture'),
  ).toBe(true);
  await page.evaluate(() => window.officeRange.destroy());
});
