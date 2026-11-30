import type { DocumentSource } from '@filumo/core';
import { throwIfAborted } from '@filumo/core';
import type { OfficeInput } from '../engine/io/OfficeInput';
import { createDocumentRandomAccessSource } from '../engine/io/createDocumentRandomAccessSource';
import {
  OFFICE_MIME_EXTENSION_MAP,
  tryDetectPreviewKind,
} from '../engine/parsing/formatDefinitions';
import {
  assertOfficeFileSize,
  validateOfficeResourcePolicy,
  type OfficeParseResourcePolicy,
} from '../engine/resource-policy/OfficeResourcePolicy';
import { probeOfficeContainer } from './probeOfficeContainer';
import { readOfficeFile } from './readOfficeFile';

/** 优先复用本地文件，为高效远程 OOXML 保留区间输入和原始鉴权来源。 */
export async function prepareOfficeInput(
  source: DocumentSource,
  signal: AbortSignal,
  policy?: OfficeParseResourcePolicy,
): Promise<OfficeInput> {
  validateOfficeResourcePolicy(policy);
  // 元数据已知时先检查大小，不能为识别匿名容器先读取超过策略的来源。
  assertOfficeFileSize(source.size, policy);
  const blob = await source.readBlob?.(signal);
  throwIfAborted(signal);
  if (blob) {
    assertOfficeFileSize(blob.size, policy);
    return readOfficeFile(source, signal, blob);
  }
  const metadataKind = () =>
    tryDetectPreviewKind(source.name ?? '') ??
    tryDetectPreviewKind(
      'document' +
        (OFFICE_MIME_EXTENSION_MAP[
          source.mimeType?.split(';')[0].trim().toLowerCase() ?? ''
        ] ?? ''),
    );
  let kind = metadataKind();
  if (kind === 'doc' || kind === 'xls' || kind === 'ppt')
    return readOfficeFile(source, signal);
  const reader = await source.getRangeReader?.(signal);
  throwIfAborted(signal);
  if (!reader) return readOfficeFile(source, signal);
  assertOfficeFileSize(reader.length, policy);
  kind = metadataKind() ?? (await probeOfficeContainer(source, signal, policy));
  if (kind !== 'docx' && kind !== 'xlsx' && kind !== 'pptx')
    return readOfficeFile(source, signal);
  const random = createDocumentRandomAccessSource(reader, signal);
  return {
    ...random,
    kind: 'range',
    name: source.name || 'document.' + kind,
    mimeType: source.mimeType,
    previewKind: kind,
  };
}
