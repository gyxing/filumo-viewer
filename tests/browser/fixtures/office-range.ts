import { createViewer } from '../../../packages/viewer/dist/modules/dom/index.js';
import { office } from '../../../packages/viewer/dist/modules/office/index.js';

let viewer: ReturnType<typeof createViewer> | undefined;
let workerStarts = 0;
let originalFile: { name: string; size: number; real: boolean } | undefined;
const errors: { message: string; code?: string }[] = [];

Object.assign(window, {
  officeRange: {
    async open(
      kind: string,
      mode: string,
      worker: 'never' | 'auto' | 'always',
      id: string,
      failWorker = false,
      linkCallback = false,
    ) {
      viewer = createViewer(document.getElementById('host')!, {
        plugins: [
          office({
            worker,
            workerFactory: () => {
              workerStarts++;
              if (failWorker) throw new Error('模拟部署环境无法启动 Worker');
              return new Worker('/office-worker.js', { type: 'module' });
            },
            onHyperlinkActivate: linkCallback
              ? (event) => {
                  originalFile = {
                    name: event.file.name,
                    size: event.file.size,
                    real: event.file instanceof File,
                  };
                  event.preventDefault();
                }
              : undefined,
          }),
        ],
        height: 640,
        onError(error) {
          errors.push({
            message: error.message,
            code: 'code' in error ? String(error.code) : undefined,
          });
        },
      });
      await viewer
        .open({
          url: `/files/${kind}?mode=${mode}&id=${id}`,
          name: 'sample.' + kind,
          request: { headers: { 'X-Preview-Auth': 'fixture' } },
        })
        .catch(() => undefined);
      return {
        status: viewer.getSnapshot().status,
        mode: (
          viewer.getSnapshot().session?.data as
            | { preview?: { mode?: string } }
            | undefined
        )?.preview?.mode,
        errors,
        workerStarts,
      };
    },
    async destroy() {
      await viewer?.destroy();
    },
    metrics: () => ({ originalFile }),
  },
});
