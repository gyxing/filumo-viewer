import type { DocumentInput, DocumentOpenOptions } from '@filumo/core';
import { abortError, createDocumentController, notify } from '@filumo/core';
import type { ViewerCapabilities } from './capabilities/types';
import type {
  ViewHandle,
  ViewOptions,
  ViewerHandle,
  ViewerOptions,
} from './contracts';
import './shell.less';
import { createDownloadControl } from './shell/DownloadControl';
import { createReadingNotice } from './shell/ReadingNotice';
import { bindCapabilities } from './shell/bindCapabilities';
import { labelShellButton, updateFileIcon } from './shell/icons';
import type { ToolbarItem } from './shell/overflow';
import { createViewerStatus } from './shell/status';
import {
  toolbarCapabilities,
  toolbarConfigurationKey,
} from './shell/toolbarCapabilities';
import { useStyles as acquireStyles } from './styles';
import { createViewerState } from './viewerState';
import { waitForView } from './waitForView';

/** 每项清理都必须尝试，保留首个错误供调用方处理。 */
async function settleCleanup(
  steps: (() => void | Promise<void>)[],
): Promise<void> {
  let failure: unknown;
  let failed = false;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  }
  if (failed) throw failure;
}

/** 创建独立预览器；格式能力由插件提供，外壳只负责通用展示和生命周期。 */
export function createViewer(
  container: HTMLElement,
  options: ViewerOptions,
): ViewerHandle {
  let viewOptions: ViewOptions = { ...options };
  let toolbarKey = toolbarConfigurationKey(
    viewOptions.toolbarActions,
    viewOptions.toolbarVisibility,
  );
  const document = container.ownerDocument;
  const controller = createDocumentController({
    plugins: options.plugins.map((plugin) => plugin.document),
    baseUrl: document.baseURI,
    resourcePolicy: options.resourcePolicy,
    pluginId: options.pluginId,
  });
  const viewerState = createViewerState();
  let acceptsCore = true;
  const releaseStyles = acquireStyles('dom', document, options.stylePolicy);
  const root = document.createElement('section');
  root.className = 'filumo-viewer';
  const toolbar = document.createElement('div');
  toolbar.className = 'filumo-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  const fileTitle = document.createElement('div');
  fileTitle.className = 'filumo-file-title';
  const fileIcon = document.createElement('span');
  fileIcon.className = 'filumo-file-icon';
  fileIcon.setAttribute('aria-hidden', 'true');
  const openButton = document.createElement('button');
  openButton.type = 'button';
  openButton.className = 'filumo-open-file';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  // 存在内容兜底时允许选择未知后缀，实际格式与可读性仍由控制器和插件确认。
  fileInput.accept = options.plugins.some(
    (plugin) => plugin.document.detectFallback,
  )
    ? ''
    : Array.from(
        new Set(
          options.plugins.flatMap((plugin) => plugin.document.extensions),
        ),
      ).join(',');
  fileInput.hidden = true;
  fileInput.tabIndex = -1;
  const pickFile = () => {
    fileInput.value = '';
    fileInput.click();
  };
  openButton.onclick = pickFile;
  const title = document.createElement('span');
  title.className = 'filumo-title';
  fileTitle.append(fileIcon, title);
  const controls = document.createElement('div');
  controls.className = 'filumo-controls';
  const download = document.createElement('button');
  download.type = 'button';
  const fullscreen = document.createElement('button');
  fullscreen.type = 'button';
  const status = document.createElement('div');
  status.className = 'filumo-status';
  status.setAttribute('role', 'status');
  const progressBox = document.createElement('div');
  progressBox.className = 'filumo-progress';
  progressBox.setAttribute('role', 'status');
  const progressHeading = document.createElement('div');
  progressHeading.className = 'filumo-progress-heading';
  const progressLabel = document.createElement('span');
  progressLabel.className = 'filumo-progress-label';
  const progressValue = document.createElement('span');
  progressValue.className = 'filumo-progress-value';
  const progressBar = document.createElement('progress');
  progressBar.max = 100;
  progressHeading.append(progressLabel, progressValue);
  progressBox.append(progressHeading, progressBar);
  const retry = document.createElement('button');
  retry.type = 'button';
  const renderStatus = createViewerStatus(status, retry, pickFile);
  const viewport = document.createElement('div');
  viewport.className = 'filumo-viewport';
  // 内容区始终占据剩余空间，进度浮层显隐不参与文档视口的高度计算。
  const body = document.createElement('div');
  body.className = 'filumo-viewer-body';
  body.append(status, viewport, progressBox);
  const downloadNotice = createReadingNotice(document, () =>
    download.focus({ preventScroll: true }),
  );
  body.append(downloadNotice.element);
  let downloadNoticeId = 0;
  // 能力绑定会把外壳与格式操作统一移入主栏，并在末尾添加更多入口。
  toolbar.append(fileTitle, openButton, controls, download, fullscreen);
  root.append(toolbar, body, fileInput);
  container.append(root);
  let view: ViewHandle | undefined;
  let viewAbort: AbortController | undefined;
  let generation = 0;
  let disposed = false;
  let active = true;
  let lastInput: DocumentInput | undefined;
  let lastSelection: DocumentOpenOptions | undefined;
  let destroying: Promise<void> | undefined;
  let capabilities: ViewerCapabilities = {};
  const capabilityListeners = new Set<() => void>();
  const children = new Set<ViewerHandle>();
  const report = (cause: unknown) => {
    if (disposed) return;
    const error = cause instanceof Error ? cause : new Error(String(cause));
    if (viewerState.getSnapshot().status === 'error') {
      status.hidden = false;
      renderStatus(
        'error',
        viewOptions.locale === 'en-US',
        lastInput !== undefined,
        false,
        error,
        viewOptions.toolbarVisibility?.open !== false,
      );
    } else {
      downloadNotice.update(
        ++downloadNoticeId,
        error.message,
        viewOptions.locale,
      );
    }
    try {
      options.onError?.(error);
    } catch {
      /* 外部回调不能破坏资源清理。 */
    }
  };
  const bindings = bindCapabilities(controls, report);
  let downloadControl: ReturnType<typeof createDownloadControl>;
  const currentCapabilities = (): ViewerCapabilities => ({
    ...toolbarCapabilities(
      capabilities,
      viewOptions.toolbarActions,
      viewOptions.toolbarVisibility,
    ),
    download: downloadControl.capability(),
  });
  function emitCapabilities() {
    notify(capabilityListeners);
    try {
      options.onCapabilitiesChange?.(currentCapabilities());
    } catch {
      /* 观察者不拥有当前能力状态。 */
    }
  }
  downloadControl = createDownloadControl(
    download,
    root,
    () => ({
      session: viewerState.getSnapshot().session,
      ready: viewerState.getSnapshot().status === 'ready' && !!view,
      active,
      locale: viewOptions.locale,
      showDownload: viewOptions.toolbarVisibility?.download,
      capabilities,
      handler: options.downloadOriginal,
    }),
    () => {
      updateBindings(true);
      emitCapabilities();
    },
    (error) => {
      if (!disposed && !(error instanceof Error && error.name === 'AbortError'))
        downloadNotice.update(
          ++downloadNoticeId,
          error instanceof Error ? error.message : String(error),
          viewOptions.locale,
        );
    },
  );
  let downloadStateKey = '';
  let shellKey: string | undefined;
  let boundCapabilities: ViewerCapabilities | undefined;
  let boundLocale: ViewOptions['locale'];
  let boundAvailable: boolean | undefined;
  let boundToolbarActions: ViewOptions['toolbarActions'];
  let boundToolbarVisibility: ViewOptions['toolbarVisibility'];
  let boundShellKey: string | undefined;
  let boundDownloadStateKey: string | undefined;
  function updateBindings(force = false) {
    const available = viewerState.getSnapshot().status === 'ready' && active;
    // 进度不会改变格式能力，跳过重复布局仍保留新能力对象中的最新操作回调。
    if (
      !force &&
      boundCapabilities === capabilities &&
      boundLocale === viewOptions.locale &&
      boundToolbarActions === viewOptions.toolbarActions &&
      boundToolbarVisibility === viewOptions.toolbarVisibility &&
      boundShellKey === shellKey &&
      boundDownloadStateKey === downloadStateKey &&
      boundAvailable === available
    )
      return;
    // 外壳操作和格式控件统一参与单行收纳，菜单仍调用各自原有通道。
    const shellItems: ToolbarItem[] = [];
    if (!openButton.hidden)
      shellItems.push({
        node: openButton,
        order: -100,
        priority: 70,
        menu: {
          id: 'toolbar.open',
          label: openButton.getAttribute('aria-label') ?? '打开文件',
          icon: 'open',
          run: pickFile,
        },
      });
    const downloadItem = downloadControl.toolbarItem();
    if (!downloadItem.node.hidden) shellItems.push(downloadItem);
    if (!fullscreen.hidden)
      shellItems.push({
        node: fullscreen,
        order: 1001,
        priority: 60,
        menu: {
          id: 'toolbar.fullscreen',
          label: fullscreen.getAttribute('aria-label') ?? '全屏',
          icon:
            document.fullscreenElement === root
              ? 'exitFullscreen'
              : 'fullscreen',
          run: () => fullscreen.click(),
        },
      });
    bindings.update(
      toolbarCapabilities(
        capabilities,
        viewOptions.toolbarActions,
        viewOptions.toolbarVisibility,
      ),
      viewOptions.locale,
      available,
      shellItems,
      new Set(viewOptions.toolbarActions?.map((action) => action.id)),
    );
    boundCapabilities = capabilities;
    boundLocale = viewOptions.locale;
    boundAvailable = available;
    boundToolbarActions = viewOptions.toolbarActions;
    boundToolbarVisibility = viewOptions.toolbarVisibility;
    boundShellKey = shellKey;
    boundDownloadStateKey = downloadStateKey;
  }
  const publish = (next: ViewerCapabilities) => {
    capabilities = next;
    // 插件允许原地更新能力对象；显式发布必须刷新，只有纯进度刷新可以复用。
    downloadControl.update();
    updateBindings(true);
    emitCapabilities();
  };
  const refresh = () => {
    const snapshot = viewerState.getSnapshot();
    const en = viewOptions.locale === 'en-US';
    const isFullscreen = document.fullscreenElement === root;
    const nextShellKey = JSON.stringify([
      snapshot.session?.source.name,
      en,
      viewOptions.theme,
      viewOptions.toolbar,
      viewOptions.height,
      viewOptions.toolbarVisibility,
      isFullscreen,
      typeof root.requestFullscreen,
    ]);
    // 静态外壳只跟随展示配置变化，不让连续进度重复写按钮与尺寸。
    if (shellKey !== nextShellKey) {
      shellKey = nextShellKey;
      title.textContent =
        snapshot.session?.source.name ?? (en ? 'Document preview' : '文档预览');
      title.title = title.textContent;
      updateFileIcon(fileIcon, snapshot.session?.source.name);
      toolbar.setAttribute(
        'aria-label',
        en ? 'Document toolbar' : '文档工具栏',
      );
      labelShellButton(openButton, en ? 'Open file' : '打开文件', 'open');
      openButton.hidden = viewOptions.toolbarVisibility?.open === false;
      root.dataset.theme = viewOptions.theme ?? 'light';
      toolbar.hidden = viewOptions.toolbar === false;
      root.style.height =
        typeof viewOptions.height === 'number'
          ? viewOptions.height + 'px'
          : viewOptions.height ?? '560px';
      labelShellButton(
        fullscreen,
        isFullscreen
          ? en
            ? 'Exit fullscreen'
            : '退出全屏'
          : en
          ? 'Fullscreen'
          : '全屏',
        isFullscreen ? 'exitFullscreen' : 'fullscreen',
        true,
      );
      fullscreen.hidden =
        typeof root.requestFullscreen !== 'function' ||
        viewOptions.toolbarVisibility?.fullscreen === false;
      retry.textContent = en ? 'Retry' : '重试';
      progressBar.setAttribute(
        'aria-label',
        en ? 'Document loading progress' : '文档加载进度',
      );
    }
    root.dataset.state = snapshot.status;
    downloadControl.update();
    const downloadState = downloadControl.capability();
    const nextDownloadKey = JSON.stringify([
      downloadState.enabled,
      downloadState.reason,
    ]);
    if (nextDownloadKey !== downloadStateKey) {
      downloadStateKey = nextDownloadKey;
      emitCapabilities();
    }
    root.setAttribute(
      'aria-busy',
      String(snapshot.status === 'loading' || snapshot.status === 'detecting'),
    );
    const progress = snapshot.progress;
    progressBox.hidden =
      !progress ||
      snapshot.status === 'error' ||
      snapshot.status === 'cancelled';
    const percentage =
      progress?.total && progress.loaded !== undefined
        ? Math.max(0, Math.min(100, (progress.loaded / progress.total) * 100))
        : undefined;
    progressLabel.textContent = progress?.phase ?? '';
    progressLabel.title = progressLabel.textContent;
    // 无可靠总量时保留不定进度，避免阶段文字旁出现虚假的百分比。
    const hasPercentage =
      percentage !== undefined && Number.isFinite(percentage);
    progressValue.textContent = hasPercentage
      ? Math.round(percentage) + '%'
      : '';
    progressValue.hidden = !hasPercentage;
    if (!hasPercentage) progressBar.removeAttribute('value');
    else progressBar.value = percentage;
    status.hidden =
      snapshot.status === 'ready' ||
      (Boolean(progress) && snapshot.status !== 'error');
    status.setAttribute(
      'role',
      snapshot.status === 'error' ? 'alert' : 'status',
    );
    renderStatus(
      snapshot.status,
      en,
      lastInput !== undefined,
      false,
      snapshot.error,
      viewOptions.toolbarVisibility?.open !== false,
    );
    updateBindings();
    try {
      options.onStateChange?.(snapshot);
    } catch {
      /* 外部观察者异常不影响查看器。 */
    }
  };
  const unsubscribe = controller.subscribe(() => {
    if (!acceptsCore) return;
    viewerState.setCore(controller.getSnapshot());
    refresh();
  });
  refresh();
  const releaseView = async () => {
    const previous = view;
    view = undefined;
    await settleCleanup([
      () => {
        publish({});
      },
      () => {
        viewport.replaceChildren();
      },
      async () => {
        await previous?.dispose();
      },
    ]);
  };
  const handle: ViewerHandle = {
    async open(input, selection) {
      if (disposed) throw new Error('查看器已释放');
      lastInput = input;
      lastSelection = selection;
      const task = ++generation;
      viewAbort?.abort(abortError());
      const abort = (viewAbort = new AbortController());
      acceptsCore = false;
      viewerState.begin();
      refresh();
      let stopSession: (() => void) | undefined;
      try {
        await waitForView(releaseView, abort.signal);
        if (generation !== task || disposed || abort.signal.aborted)
          throw abort.signal.reason ?? abortError();
        await waitForView(() => {
          acceptsCore = true;
          return controller.open(input, selection);
        }, abort.signal);
        if (generation !== task || disposed || abort.signal.aborted)
          throw abort.signal.reason ?? abortError();
        const snapshot = controller.getSnapshot();
        const plugin = options.plugins.find(
          (item) => item.document.id === snapshot.pluginId,
        );
        if (!plugin || !snapshot.session)
          throw new Error('文档插件没有交付会话');
        const sessionSignal = snapshot.session.signal;
        const cancel = () => abort.abort(sessionSignal.reason ?? abortError());
        sessionSignal.addEventListener('abort', cancel, { once: true });
        stopSession = () => sessionSignal.removeEventListener('abort', cancel);
        if (sessionSignal.aborted) cancel();
        const factory = await waitForView(
          () => plugin.loadView(),
          abort.signal,
        );
        if (generation !== task || disposed || abort.signal.aborted)
          throw abort.signal.reason ?? abortError();
        const mount = document.createElement('div');
        mount.className = 'filumo-document-mount';
        viewport.replaceChildren(mount);
        const mounted = await waitForView(
          () =>
            factory.mount({
              container: mount,
              session: snapshot.session!,
              options: viewOptions,
              stylePolicy: options.stylePolicy,
              createChildViewer(container, configuration = {}) {
                const child = createViewer(container, {
                  ...options,
                  ...viewOptions,
                  ...configuration,
                  height: configuration.height ?? '100%',
                  toolbarActions: configuration.toolbarActions,
                  plugins: options.plugins,
                  onReady: undefined,
                  onStateChange: undefined,
                  onCapabilitiesChange: undefined,
                  onError: undefined,
                });
                children.add(child);
                const destroy = child.destroy.bind(child);
                child.destroy = () => {
                  children.delete(child);
                  return destroy();
                };
                return child;
              },
              onError(cause) {
                if (task === generation && !disposed && !abort.signal.aborted)
                  report(cause);
              },
              setCapabilities(next) {
                if (task === generation && !disposed && !abort.signal.aborted)
                  publish(next);
              },
            }),
          abort.signal,
          (late) => late.dispose(),
        );
        if (generation !== task || disposed || abort.signal.aborted) {
          await Promise.resolve()
            .then(() => mounted.dispose())
            .catch(() => undefined);
          throw abort.signal.reason ?? abortError();
        }
        view = mounted;
        view.setActive(active);
        if (generation !== task || disposed || abort.signal.aborted)
          throw abort.signal.reason ?? abortError();
        viewerState.mounted();
        refresh();
        try {
          if (viewerState.getSnapshot().status === 'ready')
            options.onReady?.(snapshot.session);
        } catch {
          /* 不让就绪观察者打断交付。 */
        }
      } catch (cause) {
        if (task === generation && !disposed) {
          const core = controller.getSnapshot();
          // 清理产生的 AbortError 不能覆盖会话已发布的真实解析失败。
          const error =
            core.status === 'error' && core.error
              ? core.error
              : cause instanceof Error
              ? cause
              : new Error(String(cause));
          const cancelled =
            core.status !== 'error' &&
            (abort.signal.aborted || error.name === 'AbortError');
          viewerState.fail(error, cancelled);
          refresh();
          if (!cancelled && task === generation && !disposed) report(error);
          throw error;
        }
        throw cause;
      } finally {
        stopSession?.();
      }
    },
    update(next) {
      viewOptions = { ...viewOptions, ...next };
      const nextToolbarKey = toolbarConfigurationKey(
        viewOptions.toolbarActions,
        viewOptions.toolbarVisibility,
      );
      const toolbarChanged = nextToolbarKey !== toolbarKey;
      toolbarKey = nextToolbarKey;
      if (toolbarChanged) updateBindings(true);
      refresh();
      if (toolbarChanged) emitCapabilities();
      view?.update(viewOptions);
      for (const child of children)
        child.update({
          theme: viewOptions.theme,
          locale: viewOptions.locale,
          watermark: viewOptions.watermark,
        });
    },
    setActive(value) {
      active = value;
      view?.setActive(value);
      for (const child of children) child.setActive(value);
      refresh();
    },
    getSnapshot: viewerState.getSnapshot,
    subscribe: viewerState.subscribe,
    getCapabilities: currentCapabilities,
    subscribeCapabilities(listener) {
      if (disposed) return () => undefined;
      capabilityListeners.add(listener);
      return () => {
        capabilityListeners.delete(listener);
      };
    },
    destroy() {
      if (destroying) return destroying;
      disposed = true;
      generation++;
      viewAbort?.abort(abortError());
      unsubscribe();
      destroying = settleCleanup([
        async () => {
          const results = await Promise.allSettled(
            [...children].map((child) =>
              Promise.resolve().then(() => child.destroy()),
            ),
          );
          const failed = results.find(
            (result): result is PromiseRejectedResult =>
              result.status === 'rejected',
          );
          if (failed) throw failed.reason;
        },
        releaseView,
        () => controller.destroy(),
        () => downloadControl.dispose(),
        () => bindings.dispose(),
        () => document.removeEventListener('fullscreenchange', refresh),
        () => {
          capabilityListeners.clear();
        },
        () => root.remove(),
        releaseStyles,
        () => downloadNotice.dispose(),
        () => {
          lastInput = undefined;
          lastSelection = undefined;
          viewerState.dispose();
          try {
            options.onStateChange?.(viewerState.getSnapshot());
          } catch {
            /* 观察者不拥有清理流程。 */
          }
        },
      ]);
      return destroying;
    },
  };
  document.addEventListener('fullscreenchange', refresh);
  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    if (file) void handle.open(file).catch(() => undefined);
  };
  retry.onclick = () => {
    if (lastInput !== undefined)
      void handle.open(lastInput, lastSelection).catch(() => undefined);
  };
  fullscreen.onclick = () => {
    void (
      document.fullscreenElement === root
        ? document.exitFullscreen()
        : root.requestFullscreen()
    ).catch(report);
  };
  root.addEventListener('keydown', (event) => {
    if (
      !event.defaultPrevented &&
      active &&
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 'f' &&
      capabilities.search
    ) {
      event.preventDefault();
      void capabilities.search
        .setQuery(capabilities.search.query)
        .catch(report);
    }
  });
  return handle;
}
