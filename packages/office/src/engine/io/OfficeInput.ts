import type { PreviewKind } from '../parsing/formatDefinitions';
import type { RandomAccessSource } from './RandomAccessSource';

/** 远程 OOXML 使用真实区间输入，不通过空 File 伪装已经下载完整文件。 */
export interface OfficeRangeInput extends RandomAccessSource {
  readonly kind: 'range';
  readonly name: string;
  readonly mimeType?: string;
  readonly previewKind: Extract<PreviewKind, 'docx' | 'xlsx' | 'pptx'>;
}
export type OfficeInput = File | OfficeRangeInput;

/** 判断内部来源是否需要始终使用按需解析路径。 */
export function isOfficeRangeInput(
  input: OfficeInput,
): input is OfficeRangeInput {
  return 'kind' in input && input.kind === 'range';
}
