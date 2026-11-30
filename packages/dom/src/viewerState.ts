import type { ControllerSnapshot } from '@filumo/core';
import { notify } from '@filumo/core';

/** 将文档会话与视图交付状态归并，避免解析完成被误认为预览已可用。 */
export function createViewerState() {
  let core: ControllerSnapshot = { status: 'idle' };
  let snapshot = core;
  let phase: 'idle' | 'loading' | 'ready' | 'error' | 'cancelled' | 'disposed' =
    'idle';
  let failure: Error | undefined;
  const listeners = new Set<() => void>();
  const publish = () => {
    snapshot =
      phase === 'disposed'
        ? { status: 'disposed' }
        : failure
        ? {
            ...core,
            status: phase === 'cancelled' ? 'cancelled' : 'error',
            error: failure,
          }
        : core.status === 'ready' && phase !== 'ready'
        ? { ...core, status: 'loading' }
        : core;
    notify(listeners);
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      if (phase === 'disposed') return () => undefined;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    begin() {
      core = { status: 'loading' };
      phase = 'loading';
      failure = undefined;
      publish();
    },
    setCore(next: ControllerSnapshot) {
      if (phase === 'disposed') return;
      core = next;
      publish();
    },
    mounted() {
      phase = 'ready';
      publish();
    },
    fail(error: Error, cancelled = false) {
      failure = error;
      phase = cancelled ? 'cancelled' : 'error';
      publish();
    },
    dispose() {
      phase = 'disposed';
      failure = undefined;
      core = { status: 'disposed' };
      publish();
      listeners.clear();
    },
  };
}
