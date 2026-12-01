/** SheetJS expands .xlsx in memory. Larger workbooks must be saved as CSV. */
export const XLSX_UPLOAD_MAX_BYTES = 30 * 1024 * 1024;

const XLSX_TOO_LARGE_MESSAGE =
  'XLSX Files Must Be Less Than 30 MB. Convert This File To A CSV File First.';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function isXlsxUpload(
  fileName: string | null | undefined,
  mimeType?: string | null
): boolean {
  const name = String(fileName ?? '')
    .trim()
    .toLowerCase();
  if (name.endsWith('.xlsx')) {
    return true;
  }
  const mime = String(mimeType ?? '')
    .trim()
    .toLowerCase();
  return mime === XLSX_MIME || mime.startsWith(`${XLSX_MIME};`);
}

export class XlsxUploadTooLargeError extends Error {
  readonly statusCode = 400;

  constructor() {
    super(XLSX_TOO_LARGE_MESSAGE);
    this.name = 'XlsxUploadTooLargeError';
  }
}
