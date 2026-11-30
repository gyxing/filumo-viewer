import {
  OFFICE_FORMAT_METADATA,
  SUPPORTED_OFFICE_EXTENSIONS,
} from './engine/parsing/formatDefinitions';
import type { OfficeFactory } from './factoryTypes';

/** 注册轻量 Office 描述符，真正打开文件时才加载解析与视图代码。 */
export const office: OfficeFactory = (options = {}) => {
  const mimeTypes: string[] = Object.values(OFFICE_FORMAT_METADATA).flatMap(
    (format) => format.mimeTypes.map((item) => item.mimeType),
  );
  const builtInWorker = () =>
    new Worker(new URL('./worker.js', import.meta.url), {
      type: 'module',
      name: 'filumo-office',
    });
  return {
    document: {
      id: 'office',
      // 无可靠后缀时先确认 Office 身份，普通 ZIP 再交给归档插件。
      priority: 10,
      protocolVersion: 1,
      extensions: SUPPORTED_OFFICE_EXTENSIONS,
      mimeTypes,
      async detect(source, signal) {
        const extension = source.name?.toLowerCase().match(/\.[^.]+$/)?.[0];
        const metadataMatch = Boolean(
          (extension &&
            (SUPPORTED_OFFICE_EXTENSIONS as readonly string[]).includes(
              extension,
            )) ||
            (source.mimeType &&
              mimeTypes.includes(
                source.mimeType.split(';')[0].trim().toLowerCase(),
              )),
        );
        if (metadataMatch) return true;
        const { probeOfficeContainer } = await import(
          './runtime/probeOfficeContainer'
        );
        return (
          (await probeOfficeContainer(
            source,
            signal,
            options.resourcePolicy,
          )) !== undefined
        );
      },
      async load() {
        const { openOffice } = await import('./runtime/openOffice');
        return {
          open: (source, context) =>
            openOffice(source, context, {
              ...options,
              workerFactory:
                options.workerFactory ??
                (typeof Worker === 'undefined' ? undefined : builtInWorker),
            }),
        };
      },
    },
    async loadView() {
      const { mountSelectedOffice } = await import('./runtime/selectRenderer');
      return { mount: mountSelectedOffice };
    },
  };
};
