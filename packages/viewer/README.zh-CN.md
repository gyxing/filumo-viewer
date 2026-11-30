# @filumo/viewer

<p>
<a href="https://github.com/gyxing/filumo-viewer/blob/master/packages/viewer/README.md">English</a> | <strong>简体中文</strong> ·
<a href="https://gyxing.github.io/filumo-viewer/playground" target="_blank" rel="noopener noreferrer">在线示例</a> ·
<a href="https://gyxing.github.io/filumo-viewer/docs" target="_blank" rel="noopener noreferrer">对接文档</a>
</p>

Filumo 统一分发包，提供 DOM、React、Vue 3、Vue 2 和十类格式的独立入口。宿主只安装一个 Filumo 包，按入口选择需要的框架与格式。

本文档对应 **0.1.2**。以下命令展示 npm 发布后的消费方式；从当前源码工作区使用时，请先按接入指南构建各包。

## 主要能力

- standardPlugins 是只读插件数组，不是需要调用的函数。
- 聚合 Office、Text、JSON、Markdown、Image、PDF、CSV、XML、Code、Archive，格式实现仍在打开对应文件后加载。
- 本包包含各格式的独立 ESM、Worker、资源及声明文件，运行依赖仅保留第三方库。静态子入口选择格式，打开文件时继续异步加载对应引擎。

## 安装

```sh
pnpm add @filumo/viewer
# 或使用 npm
npm install @filumo/viewer
```

## 最小接入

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

将示例 URL 换成真实可访问的文件地址，或在文件选择事件中传入 File。20 MiB 等示例限制是宿主配置，不是库默认限制；关闭时由句柄释放会话、资源与样式租约。

## 常用配置

| 配置项                                                             | 默认值             | 说明                                                                          |
| ------------------------------------------------------------------ | ------------------ | ----------------------------------------------------------------------------- |
| `standardPlugins`                                                  | 十个插件的只读数组 | 传给 createViewer 或 DocumentViewer 的 plugins；不要写成 standardPlugins()。  |
| `office / pdf / image / text / json / markdown / csv / xml / code` | 对应工厂           | 按需配置单个插件，或用于替换标准数组中的某个实例。                            |
| `查看器配置`                                                       | 由外壳提供         | height、theme、locale、resourcePolicy 等传给 DOM 或适配组件，不传给本包数组。 |

完整类型以公开声明与源码为准；没有列出的功能不能通过猜测选项名开启。

## 自定义预设与加载方式

standardPlugins 是只读数组，不是函数。安装本包包含全部格式依赖，但导入轻量描述符不代表已经加载全部引擎；实际实现按打开的格式加载。

需要自定义 PDF 资产位置时，可以替换标准数组中的 PDF 实例，避免重复注册相同插件 ID：

```ts
import { standardPlugins, pdf } from '@filumo/viewer';

const plugins = [
  ...standardPlugins.filter((plugin) => plugin.document.id !== 'pdf'),
  pdf({ assetsBaseUrl: '/filumo-pdf/' }),
];
```

plugins 交给 DOM 或适配组件。标准数组内的 pdf() 默认使用包内资源；上例选择自定义 assetsBaseUrl 时，宿主才负责该外部目录的部署。需要限定生产格式时只注册相应子入口；独立包模式可按需安装格式包。

## 样式与资源

默认使用各格式的自动样式。external 模式加载 DOM、Office、Text、JSON、Markdown、Image、PDF、CSV、XML、Code、Archive 的 styles.css；本包不存在 @filumo/viewer/styles.css。

统一包的 external 样式从 @filumo/viewer/dom/styles.css、@filumo/viewer/office/styles.css 等公开子入口导入；Office 图片弹层另导入 @filumo/viewer/image/styles.css。独立包模式才需要逐包声明实际 CSS 来源依赖。

Worker 需要保留所属包 worker.js 与 worker-chunks 的相对结构；PDF 默认集成同版本引擎、字体、CMap、WASM、ICC 和文字层样式，外部资源覆盖是可选高级配置。本包不包含编辑、保存、OCR 或转换；createViewer 从 @filumo/viewer/dom 导入，框架组件从对应框架子入口导入。

## 输入与运行环境

字符串输入表示 URL，不表示文件正文；直接文本内容请使用 File/Blob。支持的来源还包括 Uint8Array、带 name/mimeType/request 的 URL 对象和自定义 DocumentSource 工厂。远程文件和辅助资源需要满足宿主的网络、CORS 与 CSP 配置。

包以 ESM 发布，包含 TypeScript 声明；不提供 CommonJS require 入口。查看器挂载、图片解码和文件选择在浏览器执行；导入轻量入口不等于支持在服务端渲染文件。宿主应在客户端生命周期创建实例，并在不再使用时销毁。

## 公开入口

| 公开入口                     | 用途                                   |
| ---------------------------- | -------------------------------------- |
| `@filumo/viewer`             | standardPlugins 只读数组与十个格式工厂 |
| `@filumo/viewer/dom`         | 原生 createViewer 与句柄类型           |
| `@filumo/viewer/react`       | React DocumentViewer 与框架图标类型    |
| `@filumo/viewer/vue`         | Vue 3 DocumentViewer                   |
| `@filumo/viewer/vue2`        | Vue 2 DocumentViewer                   |
| `@filumo/viewer/office`      | Office 插件工厂与公开类型              |
| `@filumo/viewer/pdf`         | PDF 插件工厂与公开类型                 |
| `@filumo/viewer/archive/zip` | 独立 ZIP 插件入口                      |

未列出的包内路径不是稳定公共 API。独立格式不依赖 React/Vue 适配层，宿主只安装实际需要的格式和适配包。

## Filumo 包清单

当前包已加粗。每个包独立发布，包名链接到 npm，源码链接指向项目实际仓库。

<!-- filumo-packages:start -->

| 包（点击进入 npm）                                                 | 用途                                         | 源码说明                                                                                        |
| ------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [@filumo/core](https://www.npmjs.com/package/@filumo/core)         | 无 UI 的来源、插件协议、会话和公共文本处理   | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/core/README.zh-CN.md)     |
| [@filumo/dom](https://www.npmjs.com/package/@filumo/dom)           | 原生 DOM 查看器、工具栏、原文、大纲和共享 UI | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/dom/README.zh-CN.md)      |
| **[@filumo/viewer](https://www.npmjs.com/package/@filumo/viewer)** | 十类格式插件的标准预设与工厂聚合             | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/viewer/README.zh-CN.md)   |
| [@filumo/office](https://www.npmjs.com/package/@filumo/office)     | Word、Excel、PowerPoint 与受支持的旧格式     | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/office/README.zh-CN.md)   |
| [@filumo/pdf](https://www.npmjs.com/package/@filumo/pdf)           | PDF 连续阅读、大纲、缩略图和查找             | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/pdf/README.zh-CN.md)      |
| [@filumo/image](https://www.npmjs.com/package/@filumo/image)       | 图片预览、缩放、旋转、拖动及共享弹层         | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/image/README.zh-CN.md)    |
| [@filumo/text](https://www.npmjs.com/package/@filumo/text)         | 纯文本、日志、编码识别与可读文本兜底         | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/text/README.zh-CN.md)     |
| [@filumo/json](https://www.npmjs.com/package/@filumo/json)         | JSON / JSONC / JSONL / NDJSON 原文与结构     | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/json/README.zh-CN.md)     |
| [@filumo/markdown](https://www.npmjs.com/package/@filumo/markdown) | Markdown 阅读、大纲、GFM 排版与代码高亮      | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/markdown/README.zh-CN.md) |
| [@filumo/csv](https://www.npmjs.com/package/@filumo/csv)           | CSV / TSV 只读表格、虚拟滚动和查找           | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/csv/README.zh-CN.md)      |
| [@filumo/xml](https://www.npmjs.com/package/@filumo/xml)           | XML 原文、命名空间结构树和节点定位           | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/xml/README.zh-CN.md)      |
| [@filumo/code](https://www.npmjs.com/package/@filumo/code)         | 代码、脚本、配置及样式源码的只读高亮         | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/code/README.zh-CN.md)     |
| [@filumo/react](https://www.npmjs.com/package/@filumo/react)       | React 18/19 适配组件                         | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/react/README.zh-CN.md)    |
| [@filumo/vue](https://www.npmjs.com/package/@filumo/vue)           | Vue 3（>=3.3 <4）适配组件                    | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/vue/README.zh-CN.md)      |
| [@filumo/vue2](https://www.npmjs.com/package/@filumo/vue2)         | Vue 2（^2.6.14 或 ^2.7.16）适配组件          | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/vue2/README.zh-CN.md)     |
| [@filumo/archive](https://www.npmjs.com/package/@filumo/archive)   | 压缩包目录、按需提取与包内预览               | [README](https://github.com/gyxing/filumo-viewer/blob/master/packages/archive/README.zh-CN.md)  |

<!-- filumo-packages:end -->

## 文档与反馈

- [本包源码与完整类型](https://github.com/gyxing/filumo-viewer/tree/master/packages/viewer/src)
- [框架接入指南](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/preview-integration.zh-CN.md)
- [格式能力与限制](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/compatibility.zh-CN.md)
- [文本类格式指南](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/text-formats.zh-CN.md)
- [图片与 PDF 部署](https://github.com/gyxing/filumo-viewer/blob/master/apps/docs/docs/guides/image-pdf.zh-CN.md)
- [独立框架示例](https://github.com/gyxing/filumo-viewer/tree/master/examples)
- [项目变更记录](https://github.com/gyxing/filumo-viewer/blob/master/CHANGELOG.md)
- [问题反馈](https://github.com/gyxing/filumo-viewer/issues)
- [MIT 许可证](https://github.com/gyxing/filumo-viewer/blob/master/packages/viewer/LICENSE)

## 按框架和格式选择入口

```tsx
import { DocumentViewer, type ToolbarAction } from '@filumo/viewer/react';
import { office } from '@filumo/viewer/office';
import { pdf } from '@filumo/viewer/pdf';
import { csv } from '@filumo/viewer/csv';
import { zip } from '@filumo/viewer/archive/zip';

const plugins = [office(), pdf(), csv(), zip()];
<DocumentViewer plugins={plugins} source={file} />;
```

原生 JavaScript 从 `@filumo/viewer/dom` 导入 createViewer。Vue 3 从 `@filumo/viewer/vue` 导入 DocumentViewer，Vue 2 从 `@filumo/viewer/vue2` 导入。各适配入口导出自己的 ToolbarAction、ViewOptions、ViewerConfiguration 和 ViewerHandle 类型，宿主工具栏图标沿用对应框架的渲染方式。

React 与 React DOM 要求 18 或 19，Vue 3 要求 3.3 及以上，Vue 2 支持 2.6.14/2.7.16 兼容范围。它们作为可选 peer 依赖，宿主选择对应框架版本。

所有独立包公开子入口按模块名加前缀导出，例如 `@filumo/viewer/pdf/assets`、`@filumo/viewer/pdf/worker.js`、`@filumo/viewer/office/styles.css`、`@filumo/viewer/archive/zip`。需要受控静态样式时按实际格式导入 CSS。

完整格式预设通过根入口的 standardPlugins 使用。需要限定生产格式时，显式导入并注册对应子入口。单个发布包包含全部可选文件，安装体积与宿主生产输出分别评估，资源输出由真实引用决定。Umi/Webpack 使用静态子入口和既有懒加载即可接入，MFSU 的缓存及宿主 React 实例由宿主按自身构建边界配置。

源码构建运行 `node scripts/build/packages.mjs viewer`，自动构建内部模块并生成自包含分发。维护验证可运行 `node scripts/testing/check-unified-viewer.mjs react`，只检查实际打包安装后的 React 与 Office/PDF/CSV/ZIP 组合，其他场景可指定 pdf、vue3、vue2。

## 远程 Office 按需读取

远程 DOCX/DOCM/DOTX、XLSX/XLSM/XLTX、PPTX/PPTM/POTX 在具备可靠区间能力时直接读取必要的容器目录和内容，主线程和 Worker 均复用原来源的鉴权与缓存。GET 来源需要服务端返回合法 206，并向浏览器暴露 Content-Range、ETag 等响应头；返回 200 时复用同一次完整响应。旧二进制 Office 格式继续使用原读取路径，本地文件保留当前策略。

查看器 getSnapshot/onStateChange 在视图挂载完成后才发布 ready，挂载失败发布 error。分页和资源仍可继续渐进加载。采用外置 Office Worker 时需和主包来自同一构建，避免协议不匹配。
