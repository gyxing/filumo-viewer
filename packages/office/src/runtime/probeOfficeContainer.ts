import type { DocumentSource } from '@filumo/core';
import { FilumoError, throwIfAborted } from '@filumo/core';
import { createDocumentRandomAccessSource } from '../engine/io/createDocumentRandomAccessSource';
import { openOfficeArchive } from '../engine/ooxml/archive';
import type { PreviewKind } from '../engine/parsing/formatDefinitions';
import {
  assertOfficeFileSize,
  validateOfficeResourcePolicy,
  type OfficeParseResourcePolicy,
} from '../engine/resource-policy/OfficeResourcePolicy';

const probes = new WeakMap<
  DocumentSource,
  { signal: AbortSignal; result: Promise<PreviewKind | undefined> }
>();

/** 只检查容器身份，避免普通 ZIP 被 Office 抢占；同一打开任务复用探测结果。 */
export function probeOfficeContainer(
  source: DocumentSource,
  signal: AbortSignal,
  policy?: OfficeParseResourcePolicy,
): Promise<PreviewKind | undefined> {
  throwIfAborted(signal);
  validateOfficeResourcePolicy(policy);
  assertOfficeFileSize(source.size, policy);
  const existing = probes.get(source);
  if (existing?.signal === signal) return existing.result;
  const result = probe(source, signal, policy);
  probes.set(source, { signal, result });
  void result.catch(() => {
    if (probes.get(source)?.result === result) probes.delete(source);
  });
  return result;
}

async function probe(
  source: DocumentSource,
  signal: AbortSignal,
  policy?: OfficeParseResourcePolicy,
): Promise<PreviewKind | undefined> {
  const range = await source.getRangeReader?.(signal);
  assertOfficeFileSize(range?.length, policy);
  const prefix = range
    ? await range.read(0, Math.min(8, range.length), signal)
    : source.readRange
    ? await source.readRange(0, 8, signal)
    : (await source.readAll(signal)).subarray(0, 8);
  const zip = prefix[0] === 0x50 && prefix[1] === 0x4b;
  const cfb = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every(
    (value, index) => prefix[index] === value,
  );
  if (!zip && !cfb) return undefined;
  const random = range
    ? createDocumentRandomAccessSource(range, signal)
    : undefined;
  try {
    const input =
      random ??
      (await source.readBlob?.(signal)) ??
      (await source.readAll(signal));
    throwIfAborted(signal);
    if (zip) {
      const archive = await openOfficeArchive(input, {
        signal,
        resourcePolicy: policy,
      });
      try {
        const names = new Set(
          archive.list().map((entry) => entry.path.toLowerCase()),
        );
        if (names.has('word/document.xml')) return 'docx';
        if (names.has('xl/workbook.xml')) return 'xlsx';
        if (names.has('ppt/presentation.xml')) return 'pptx';
        return undefined;
      } finally {
        await archive.close();
      }
    }
    const { openCfbRandomAccess } = await import('../engine/cfb');
    const { createBlobRandomAccessSource } = await import('../engine/io');
    const reader = await openCfbRandomAccess(
      random ??
        createBlobRandomAccessSource(
          input instanceof Uint8Array ? new Blob([input]) : (input as Blob),
        ),
      signal,
    );
    try {
      if (reader.hasEntry('EncryptedPackage'))
        throw new FilumoError('ENCRYPTED_FILE', '暂不支持加密 Office 文件');
      if (reader.hasEntry('WordDocument')) return 'doc';
      if (reader.hasEntry('Workbook') || reader.hasEntry('Book')) return 'xls';
      if (reader.hasEntry('PowerPoint Document')) return 'ppt';
      return undefined;
    } finally {
      await reader.close();
    }
  } finally {
    await random?.close();
  }
}
