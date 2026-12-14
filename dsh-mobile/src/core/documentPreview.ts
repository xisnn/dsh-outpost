import ReactNativeBlobUtil from 'react-native-blob-util';
import {docKindOf, docxHtmlToBlocks, workspaceDocxStyleMap, type DocxBlock} from './docx';

export const WORKSPACE_PREVIEW_ROWS = 200;
export const WORKSPACE_PREVIEW_COLUMNS = 32;

export type PreviewSheet = { name: string; rows: string[][]; truncated?: boolean };

export type PreviewState =
  | { phase: 'loading' }
  | { phase: 'md'; text: string }
  | { phase: 'text'; text: string }
  | { phase: 'docx'; blocks: DocxBlock[] }
  | { phase: 'sheet'; sheets: PreviewSheet[] }
  | { phase: 'error'; message: string };

export async function readDocumentPreview(
  kind: ReturnType<typeof docKindOf>, fsPath: string, readBytes: (() => Promise<string>) | undefined,
  current: () => boolean,
): Promise<PreviewState | undefined> {
  if (!readBytes && (kind === 'md' || kind === 'text')) {
    const text = await ReactNativeBlobUtil.fs.readFile(fsPath, 'utf8');
    return { phase: kind, text: String(text) };
  }

  if (kind === 'docx') {
    const { installTextDecoderPolyfill } = await import('./textdecoder');
    installTextDecoderPolyfill();
    const b64 = await (readBytes ? readBytes() : ReactNativeBlobUtil.fs.readFile(fsPath, 'base64'));
    if (!current()) return;
    const bin = ReactNativeBlobUtil.base64.decode(String(b64));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const mammoth = await import('mammoth');
    if (!current()) return;
    const options = readBytes ? {
      externalFileAccess: false,
      includeEmbeddedStyleMap: false,
      styleMap: workspaceDocxStyleMap,
      convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
    } : undefined;
    const res = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer }, options);
    if (!current()) return;
    return { phase: 'docx', blocks: docxHtmlToBlocks(res.value) };
  }

  if (kind === 'sheet') {
    const b64 = await (readBytes ? readBytes() : ReactNativeBlobUtil.fs.readFile(fsPath, 'base64'));
    if (!current()) return;
    const XLSX = await import('xlsx/dist/xlsx.mini.min.js');
    const lib = ((XLSX as { default?: unknown }).default ?? XLSX) as typeof import('xlsx');
    if (!current()) return;
    const wb = lib.read(String(b64), { type: 'base64', ...(readBytes ? { sheetStubs: true } : {}) });
    const sheets = wb.SheetNames.map((name): PreviewSheet => {
      const ws = wb.Sheets[name];
      let range: import('xlsx').Range | undefined;
      let truncated = false;
      if (readBytes && ws?.['!ref']) {
        const { s, e } = lib.utils.decode_range(ws['!ref']);
        if (!(s.r >= 0 && s.r <= e.r && e.r < 1_048_576 &&
              s.c >= 0 && s.c <= e.c && e.c < 16_384)) {
          throw new Error('工作表范围无效');
        }
        const end = {
          r: Math.min(e.r, s.r + WORKSPACE_PREVIEW_ROWS - 1),
          c: Math.min(e.c, s.c + WORKSPACE_PREVIEW_COLUMNS - 1),
        };
        range = { s, e: end };
        truncated = end.r < e.r || end.c < e.c;
      }
      const rows = lib.utils.sheet_to_json<string[]>(ws, {
        header: 1,
        raw: false,
        defval: '',
        ...(range ? { range } : {}),
      });
      if (range) {
        const { r, c } = range.s;
        const columnCount = range.e.c - c + 1;
        rows.forEach((row, rowIndex) => {
          for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
            const address = lib.utils.encode_cell({ r: r + rowIndex, c: c + columnIndex });
            const formula = ws[address]?.f;
            row[columnIndex] = formula ? `=${formula}` : row[columnIndex] ?? '';
          }
        });
      }
      return { name, rows, truncated };
    });
    return { phase: 'sheet', sheets };
  }

  return {phase: 'error', message: '这种格式暂不支持内置查看'};
}
