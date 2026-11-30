import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

let script;
test.beforeAll(async () => {
  const result = await build({
    entryPoints: ['tests/browser/fixtures/viewer-lifecycle.tsx'],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    alias: {
      react: resolve('packages/react/node_modules/react'),
      'react-dom': resolve('packages/react/node_modules/react-dom'),
      '@filumo/core': resolve('packages/core/src/index.ts'),
      '@filumo/dom': resolve('packages/dom/src/index.ts'),
    },
    // 本组只验证生命周期，样式布局由现有 UI 用例覆盖。
    plugins: [
      {
        name: 'lifecycle-styles',
        setup(builder) {
          builder.onLoad({ filter: /\.less$/ }, () => ({
            contents: '',
            loader: 'js',
          }));
        },
      },
    ],
  });
  script = result.outputFiles[0].text;
});
test.beforeEach(async ({ page }) => {
  await page.setContent('<!doctype html><div id="host"></div>');
  await page.addScriptTag({ content: script });
});

test('React 增删下载处理器后，新实例恢复当前 source', async ({ page }) => {
  await page.evaluate(() => window.lifecycle.render(false));
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.metrics().ready), {
      timeout: 2000,
    })
    .toBe(1);
  await page.evaluate(() => window.lifecycle.render(true));
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.metrics().ready), {
      timeout: 2000,
    })
    .toBe(2);
  await expect(page.locator('.filumo-document-mount')).toHaveText(
    'react.fixture',
  );
  await page.evaluate(() => window.lifecycle.render(false));
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.metrics().ready), {
      timeout: 2000,
    })
    .toBe(3);
});

test('状态订阅中再次打开文档时，新任务不会被旧 open 取消', async ({ page }) => {
  expect(await page.evaluate(() => window.lifecycle.reentrantOpen())).toEqual({
    status: 'ready',
    text: 'next.fixture',
  });
});

test('子查看器清理失败仍释放父视图，重复 destroy 不重复释放', async ({
  page,
}) => {
  expect(await page.evaluate(() => window.lifecycle.childCleanup())).toEqual({
    parent: 1,
    child: 1,
    error: 'child cleanup failed',
  });
  await expect(page.locator('.filumo-viewer')).toHaveCount(0);
});

test('视图未交付时保持 loading，挂载失败后公开 error', async ({ page }) => {
  await page.evaluate(() => window.lifecycle.startBlockedMount());
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.mountEntered()))
    .toBe(true);
  expect(await page.evaluate(() => window.lifecycle.state())).toEqual({
    status: 'loading',
    error: null,
  });
  expect(await page.evaluate(() => window.lifecycle.failMount())).toEqual({
    status: 'error',
    error: 'view mount failed',
  });
});

test('视图拒绝 undefined 时仍交付清理失败且完整释放资源', async ({ page }) => {
  expect(
    await page.evaluate(() => window.lifecycle.childCleanup(true)),
  ).toEqual({ parent: 1, child: 1, error: 'undefined' });
  await expect(page.locator('.filumo-viewer')).toHaveCount(0);
});

test('挂载清理的取消错误不覆盖后台解析的真实失败', async ({ page }) => {
  await page.evaluate(() => window.lifecycle.startBlockedMount());
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.mountEntered()))
    .toBe(true);
  expect(await page.evaluate(() => window.lifecycle.failBackground())).toEqual({
    status: 'error',
    error: 'background parse failed',
  });
  expect(await page.evaluate(() => window.lifecycle.rejection())).toBe(
    'background parse failed',
  );
});

test('React 旧实例异步销毁后不能发布迟到状态覆盖新实例', async ({ page }) => {
  await page.evaluate(() => window.lifecycle.render(false));
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.metrics().ready))
    .toBe(1);
  await page.evaluate(() => {
    window.lifecycle.delayCleanup();
    window.lifecycle.render(true);
  });
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.metrics().ready), {
      timeout: 2000,
    })
    .toBe(2);
  await page.evaluate(() => window.lifecycle.releaseCleanup());
  await expect
    .poll(() => page.evaluate(() => window.lifecycle.metrics().oldCleanupDone))
    .toBe(true);
  expect(
    await page.evaluate(() => window.lifecycle.metrics().states.at(-1)),
  ).toBe('ready');
});
