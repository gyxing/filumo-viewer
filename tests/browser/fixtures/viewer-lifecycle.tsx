import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { createSession } from '../../../packages/core/src/session';
import type {
  ViewContext,
  ViewerHandle,
  ViewerPlugin,
} from '../../../packages/dom/src/contracts';
import { createViewer } from '../../../packages/dom/src/createViewer';
import { DocumentViewer } from '../../../packages/react/src/DocumentViewer';

interface Hooks {
  errorControl?(fail: (error: Error) => void): void;
  mount?(context: ViewContext): Promise<void>;
  disposeSession?(name?: string): Promise<void>;
  disposeView?(name?: string, index?: number): Promise<void>;
}

/** 使用真实会话和查看器，仅用最小格式插件控制异步边界。 */
function plugin(hooks: Hooks = {}): ViewerPlugin {
  let mounts = 0;
  return {
    document: {
      id: 'fixture',
      protocolVersion: 1,
      extensions: ['.fixture'],
      mimeTypes: [],
      detect: async () => true,
      load: async () => ({
        open: async (source, context) => {
          const session = createSession({
            ...context,
            source,
            format: 'fixture',
            data: {},
            dispose: () => hooks.disposeSession?.(source.name),
          });
          hooks.errorControl?.((error) =>
            session.update({ status: 'error', error }),
          );
          return session;
        },
      }),
    },
    loadView: async () => ({
      mount: async (context) => {
        await hooks.mount?.(context);
        const index = ++mounts;
        context.container.textContent =
          context.session.source.name ?? 'fixture';
        return {
          update() {},
          setActive() {},
          dispose: async () => {
            await hooks.disposeView?.(context.session.source.name, index);
          },
        };
      },
    }),
  };
}

const source = new File(['preview'], 'react.fixture');
const states: string[] = [];
let ready = 0;
let delayCleanup = false;
let finishCleanup: (() => void) | undefined;
let oldCleanupDone = false;
const plugins = [
  plugin({
    disposeView: async (_name, index) => {
      if (delayCleanup && index === 1) {
        await new Promise<void>((resolve) => {
          finishCleanup = resolve;
        });
        oldCleanupDone = true;
      }
    },
  }),
];
const root = createRoot(document.getElementById('host')!);
let active: ViewerHandle | undefined;
let pending: Promise<void> | undefined;
let rejectMount: ((reason: Error) => void) | undefined;
let mountEntered = false;
let openRejection: string | undefined;
let failSession: ((error: Error) => void) | undefined;

const lifecycle = {
  async reentrantOpen() {
    const host = document.createElement('div');
    document.body.append(host);
    const viewer = createViewer(host, { plugins: [plugin()] });
    let next: Promise<void> | undefined;
    let replaced = false;
    const stop = viewer.subscribe(() => {
      if (!replaced && viewer.getSnapshot().status === 'loading') {
        replaced = true;
        next = viewer.open(new File(['next'], 'next.fixture'));
        void next.catch(() => undefined);
      }
    });
    await viewer.open(new File(['old'], 'old.fixture')).catch(() => undefined);
    await next?.catch(() => undefined);
    const result = {
      status: viewer.getSnapshot().status,
      text: host.querySelector('.filumo-document-mount')?.textContent,
    };
    stop();
    await viewer.destroy();
    host.remove();
    return result;
  },
  render(withHandler: boolean) {
    flushSync(() =>
      root.render(
        <DocumentViewer
          source={source}
          plugins={plugins}
          downloadOriginal={withHandler ? async () => {} : undefined}
          onReady={() => {
            ready++;
          }}
          onStateChange={(state) => states.push(state.status)}
        />,
      ),
    );
  },
  metrics: () => ({ ready, states, oldCleanupDone }),
  delayCleanup() {
    delayCleanup = true;
  },
  releaseCleanup() {
    finishCleanup?.();
  },
  async childCleanup(rejectUndefined = false) {
    const counts = { parent: 0, child: 0, error: '' };
    const nested = plugin({
      mount: async (context) => {
        if (context.session.source.name !== 'parent.fixture') return;
        const container = document.createElement('div');
        context.container.append(container);
        const child = context.createChildViewer!(container);
        await child.open(new File(['child'], 'child.fixture'));
      },
      disposeSession: async (name) => {
        if (name === 'child.fixture' && !rejectUndefined)
          throw new Error('child cleanup failed');
      },
      disposeView: async (name) => {
        counts[name === 'parent.fixture' ? 'parent' : 'child']++;
        if (name === 'child.fixture' && rejectUndefined) throw undefined;
      },
    });
    const host = document.createElement('div');
    document.body.append(host);
    const viewer = createViewer(host, { plugins: [nested] });
    await viewer.open(new File(['parent'], 'parent.fixture'));
    const disposal = viewer.destroy();
    if (viewer.destroy() !== disposal)
      throw new Error('destroy Promise 不幂等');
    try {
      await disposal;
    } catch (error) {
      counts.error = error instanceof Error ? error.message : String(error);
    }
    host.remove();
    return counts;
  },
  startBlockedMount() {
    const host = document.createElement('div');
    document.body.append(host);
    active = createViewer(host, {
      plugins: [
        plugin({
          errorControl: (fail) => {
            failSession = fail;
          },
          mount: async () => {
            mountEntered = true;
            await new Promise<void>((_resolve, reject) => {
              rejectMount = reject;
            });
          },
        }),
      ],
    });
    pending = active.open(new File(['pending'], 'pending.fixture'));
    void pending.catch((error) => {
      openRejection = error instanceof Error ? error.message : String(error);
    });
  },
  mountEntered: () => mountEntered,
  rejection: () => openRejection,
  state: () => ({
    status: active?.getSnapshot().status,
    error: active?.getSnapshot().error?.message ?? null,
  }),
  async failMount() {
    rejectMount?.(new Error('view mount failed'));
    await pending?.catch(() => undefined);
    return lifecycle.state();
  },
  async failBackground() {
    failSession?.(new Error('background parse failed'));
    const cancelled = new Error('cleanup cancelled');
    cancelled.name = 'AbortError';
    rejectMount?.(cancelled);
    await pending?.catch(() => undefined);
    return lifecycle.state();
  },
};

Object.assign(window, { lifecycle });
