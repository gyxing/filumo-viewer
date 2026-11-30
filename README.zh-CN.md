# Filumo 多格式文件预览

<p>
<a href="./README.md">English</a> | <strong>简体中文</strong> ·
<a href="https://gyxing.github.io/filumo-viewer/playground" target="_blank" rel="noopener noreferrer">在线示例</a> ·
<a href="https://gyxing.github.io/filumo-viewer/docs" target="_blank" rel="noopener noreferrer">对接文档</a>
</p>

Filumo is a framework-independent, plugin-based file preview toolkit for Office, PDF, images, text, structured data and source code.

Filumo 是跨框架、按需加载的多格式文件预览库。实际发布版本以各包 npm 页面为准，不兼容旧包入口。格式视图使用原生 DOM；React、Vue 3、Vue 2 仅作为薄适配层。

## 格式与选型

- Office：Word、Excel、PowerPoint 及声明支持的旧格式、宏启用文件和模板；只读取内容，不执行宏。
- 文档与数据：PDF 连续阅读、Markdown、纯文本与日志、JSON/JSONC/JSONL/NDJSON、XML、CSV/TSV。
- 图片与代码：浏览器支持的 PNG/JPEG/GIF/WebP/BMP/SVG/AVIF，以及常用代码、脚本、构建文件、配置和样式源码。
- HTML 阅读保留在 Code 包；压缩包支持目录浏览和已注册格式的包内预览，具体引擎范围与限制见 [Archive 包](./packages/archive/README.zh-CN.md)。
- 所有格式均为只读预览，不提供编辑保存、OCR 或格式转换。

默认安装统一分发包 @filumo/viewer，通过框架和格式子入口选择能力；需要十类格式时使用 standardPlugins 数组。需要分别管理模块版本时，也可选择独立包接入。引擎、视图、样式与 Worker 按实际需要加载。

## 安装与最小接入

以下命令展示对应版本发布后的 npm 消费方式；发布前请从工作区构建并按接入指南使用。

```sh
pnpm add @filumo/viewer
# 或使用 npm
npm install @filumo/viewer
```

```html
<div id="viewer"></div>
<button id="dispose" type="button">关闭预览</button>
```

```ts
import { createViewer } from '@filumo/viewer/dom';
import { standardPlugins } from '@filumo/viewer';

const container = document.getElementById('viewer');
if (!container) throw new Error('缺少预览容器');
const viewer = createViewer(container, {
  plugins: standardPlugins,
  height: 640,
  onError: (error) => console.error(error),
});

try {
  await viewer.open(new File(['# Filumo\n\n多格式文档预览'], 'example.md'));
} catch (error) {
  console.error(error);
}
document.getElementById('dispose')?.addEventListener('click', () => {
  void viewer.destroy();
});
window.addEventListener(
  'pagehide',
  () => {
    void viewer.destroy();
  },
  { once: true },
);
```

字符串输入表示 URL，正文请使用 File/Blob 或字节；远程文件及辅助资源需要满足宿主 CORS/CSP。createViewer 来自 @filumo/viewer/dom，standardPlugins 来自 @filumo/viewer，不要调用 standardPlugins()。组件或页面释放时销毁句柄。

React、Vue 3、Vue 2 宿主分别使用 @filumo/viewer/react、@filumo/viewer/vue、@filumo/viewer/vue2 的 DocumentViewer，传入稳定的 plugins 数组。每个包的 README 都有独立安装、示例、配置及资源要求。

## 样式、Worker 与 PDF 资源

auto 模式随视图取得样式租约，通常无需手工导入 CSS。external 模式需要创建前加载 @filumo/viewer/dom/styles.css 和实际格式的样式子入口；Office 图片弹层还需要 @filumo/viewer/image/styles.css。适配器与标准预设没有各自的 styles.css。

统一包接入的样式也从 @filumo/viewer 子入口导入；独立包接入时，将实际导入 CSS 的包列为宿主直接依赖。

格式 Worker 部署时保留所属包 worker.js 与 worker-chunks 相对结构。PDF 默认使用包内同版引擎、Worker、辅助资源与文字层样式；仅选择整套外部部署时才需要复制资源，详见 [PDF 包说明](https://github.com/gyxing/filumo-viewer/tree/master/packages/pdf#readme)，默认不使用公共 CDN，单项目录和整套资源根目录均可覆盖。

## Filumo 包清单

包名链接到 npm，源码说明指向项目实际仓库；各包可独立发版，遵守声明的依赖范围。

<!-- filumo-packages:start -->

| 包（点击进入 npm）                                                 | 用途                                         | 源码说明                                                                                       |
| ------------------------------------------------------------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [@filumo/core](https://www.npmjs.com/package/@filumo/core)         | 无 UI 的来源、插件协议、会话和公共文本处理   | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/core#readme)             |
| [@filumo/dom](https://www.npmjs.com/package/@filumo/dom)           | 原生 DOM 查看器、工具栏、原文、大纲和共享 UI | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/dom#readme)              |
| [@filumo/viewer](https://www.npmjs.com/package/@filumo/viewer)     | 十类格式插件的标准预设与工厂聚合             | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/viewer#readme)           |
| [@filumo/office](https://www.npmjs.com/package/@filumo/office)     | Word、Excel、PowerPoint 与受支持的旧格式     | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/office#readme)           |
| [@filumo/pdf](https://www.npmjs.com/package/@filumo/pdf)           | PDF 连续阅读、大纲、缩略图和查找             | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/pdf#readme)              |
| [@filumo/image](https://www.npmjs.com/package/@filumo/image)       | 图片预览、缩放、旋转、拖动及共享弹层         | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/image#readme)            |
| [@filumo/text](https://www.npmjs.com/package/@filumo/text)         | 纯文本、日志、编码识别与可读文本兜底         | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/text#readme)             |
| [@filumo/json](https://www.npmjs.com/package/@filumo/json)         | JSON / JSONC / JSONL / NDJSON 原文与结构     | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/json#readme)             |
| [@filumo/markdown](https://www.npmjs.com/package/@filumo/markdown) | Markdown 阅读、大纲、GFM 排版与代码高亮      | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/markdown#readme)         |
| [@filumo/csv](https://www.npmjs.com/package/@filumo/csv)           | CSV / TSV 只读表格、虚拟滚动和查找           | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/csv#readme)              |
| [@filumo/xml](https://www.npmjs.com/package/@filumo/xml)           | XML 原文、命名空间结构树和节点定位           | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/xml#readme)              |
| [@filumo/code](https://www.npmjs.com/package/@filumo/code)         | 代码、脚本、配置及样式源码的只读高亮         | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/code#readme)             |
| [@filumo/react](https://www.npmjs.com/package/@filumo/react)       | React 18/19 适配组件                         | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/react#readme)            |
| [@filumo/vue](https://www.npmjs.com/package/@filumo/vue)           | Vue 3（>=3.3 <4）适配组件                    | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/vue#readme)              |
| [@filumo/vue2](https://www.npmjs.com/package/@filumo/vue2)         | Vue 2（^2.6.14 或 ^2.7.16）适配组件          | [README](https://github.com/gyxing/filumo-viewer/tree/master/packages/vue2#readme)             |
| [@filumo/archive](https://www.npmjs.com/package/@filumo/archive)   | 压缩包目录、按需提取与包内预览               | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/archive/README.zh-CN.md) |

<!-- filumo-packages:end -->

## 工作区开发

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm docs:dev
pnpm smoke
```

apps/docs 是私有文档与烟测应用，packages 包含十六个公开组件包，examples 是独立消费宿主。当前文档中的命令不代表本次改动已执行对应验证。

pnpm smoke 默认进入 /dev/smoke-test，pnpm docs:dev 进入文档首页；两者直接编译工作区源码。包清单、品牌或构建配置变更后需正常重启服务，以读取新配置并重新生成版本及开发资源。

### 独立框架示例

```sh
pnpm demo:js
pnpm demo:react
pnpm demo:vue3
pnpm demo:vue2
```

只需选择一个服务；pnpm demo 默认原生 JavaScript，默认地址 http://127.0.0.1:4173/。同时启动时可指定不同端口，例如 pnpm demo:vue3 --port 4174。

独立示例消费已构建包，不自动构建或热更新 packages 源码。首次运行或源码变化后需构建，正在运行的独立示例也需重新启动。真实样本存放在忽略的 tests/fixtures/local，不进入公开文档。

本地文档默认从 / 访问；GitHub Pages 部署使用 FILUMO_DOCS_BASE=/filumo-viewer/，与 gyxing/filumo-viewer 仓库对应。

## 文档与反馈

- [框架接入指南](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/preview-integration.zh-CN.md)
- [API 文档](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/viewer-api.zh-CN.md)
- [文本类格式与边界](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/text-formats.zh-CN.md)
- [图片与 PDF 部署](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/image-pdf.zh-CN.md)
- [兼容范围](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/compatibility.zh-CN.md)
- [回归与本地样本](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/testing.zh-CN.md)
- [迁移说明](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/migration-from-office-file-viewer.zh-CN.md)
- [变更记录](https://github.com/gyxing/filumo-viewer/blob/master/CHANGELOG.md)
- [问题反馈](https://github.com/gyxing/filumo-viewer/issues)
- [MIT 许可证](https://github.com/gyxing/filumo-viewer/blob/master/LICENSE)

## 远程 Office 按需读取

远程 DOCX/DOCM/DOTX、XLSX/XLSM/XLTX、PPTX/PPTM/POTX 在具备可靠区间能力时直接读取必要的容器目录和内容，主线程和 Worker 均复用原来源的鉴权与缓存。GET 来源需要服务端返回合法 206，并向浏览器暴露 Content-Range、ETag 等响应头；返回 200 时复用同一次完整响应。旧二进制 Office 格式继续使用原读取路径，本地文件保留当前策略。

查看器 getSnapshot/onStateChange 在视图挂载完成后才发布 ready，挂载失败发布 error。分页和资源仍可继续渐进加载。采用外置 Office Worker 时需和主包来自同一构建，避免协议不匹配。
