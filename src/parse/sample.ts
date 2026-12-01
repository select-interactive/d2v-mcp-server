import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';

import xlsx from 'xlsx';

import { dedupeHeadersPreserveOrder } from './headerDedupe.js';
import {
  isXlsxUpload,
  XLSX_UPLOAD_MAX_BYTES,
  XlsxUploadTooLargeError,
} from './xlsxLimit.js';

/** Match busboy upload limit in uploadMasterTemplateSample */
const EXCEL_UPLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export interface TrimmedSample {
  /** CSV/TSV text containing header + first N data rows */
  sampleText: string;
  /** Parsed headers from header line */
  headers: string[];
  /** Number of data rows included (excluding header) */
  dataRowCount: number;
  /** The detected separator from the header line */
  separator: ',' | '\t';
}

export function detectSeparatorFromHeaderLine(headerLine: string): ',' | '\t' {
  const cleaned = headerLine.replace(/\r/g, '').replace(/\n/g, '');
  const tabCount = (cleaned.match(/\t/g) || []).length;
  const commaCount = (cleaned.match(/,/g) || []).length;
  return tabCount > commaCount ? '\t' : ',';
}

/**
 * Split one CSV/TSV record. Commas and tabs inside quotes stay in that field.
 * Doubled quotes ("") are an escaped quote. Newlines inside quotes become spaces.
 */
export function splitDelimitedRecord(record: string, separator: ',' | '\t'): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  const text = record.replace(/\r/g, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === '\n') {
      if (inQuotes) {
        current += ' ';
      }
      continue;
    }
    if (!inQuotes && ch === separator) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

export function parseHeaders(headerLine: string, separator: ',' | '\t'): string[] {
  const base = splitDelimitedRecord(headerLine, separator).map((raw, idx) => {
    const header = raw.trim();
    return header.length > 0 ? header : `Column_${idx + 1}`;
  });
  return dedupeHeadersPreserveOrder(base);
}

function hasUnclosedQuotes(line: string) {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '"') {
      continue;
    }
    const prev = i > 0 ? line[i - 1] : '';
    if (prev === '\\') {
      continue;
    }
    count += 1;
  }
  return count % 2 === 1;
}

export interface CsvPhysicalRecordState {
  pending: string | null;
  physicalLines: number;
}

export function createCsvPhysicalRecordState(): CsvPhysicalRecordState {
  return { pending: null, physicalLines: 0 };
}

/**
 * Join physical lines into one CSV record when a quoted field contains a newline.
 * Returns null while the record is still open. Newlines inside quotes become spaces.
 */
export function feedCsvPhysicalLine(
  state: CsvPhysicalRecordState,
  line: string,
  maxPhysicalLines = 50
): string | null {
  const cleaned = line.replace(/\r/g, '');
  state.physicalLines += 1;
  state.pending = state.pending == null ? cleaned : `${state.pending}\n${cleaned}`;
  if (hasUnclosedQuotes(state.pending) && state.physicalLines < maxPhysicalLines) {
    return null;
  }
  return flushCsvPhysicalRecord(state);
}

/** Finish a record that is still open at end of file. */
export function flushCsvPhysicalRecord(state: CsvPhysicalRecordState): string | null {
  if (state.pending == null) {
    return null;
  }
  const record = removeReturnsInsideQuotedCells(state.pending);
  state.pending = null;
  state.physicalLines = 0;
  return record;
}

function removeReturnsInsideQuotedCells(line: string) {
  let out = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      const next = line[i + 1];
      if (inQuotes && next === '"') {
        out += '""';
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
      out += ch;
      continue;
    }
    if (inQuotes && (ch === '\r' || ch === '\n')) {
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

async function streamToTempFile(
  stream: Readable,
  maxBytes: number,
  tooLargeError?: Error
): Promise<string> {
  const tmpPath = join(tmpdir(), `mft-sample-${randomUUID()}`);
  const out = createWriteStream(tmpPath);
  let total = 0;

  return await new Promise((resolve, reject) => {
    const cleanup = () => {
      fs.unlink(tmpPath).catch(() => {});
    };

    stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        stream.destroy();
        out.destroy();
        cleanup();
        reject(
          tooLargeError ??
            new Error(`File too large for sample upload (${maxBytes} bytes max)`)
        );
        return;
      }
      if (!out.write(chunk)) {
        stream.pause();
        out.once('drain', () => stream.resume());
      }
    });

    stream.on('end', () => {
      out.end();
    });

    stream.on('error', (err) => {
      out.destroy();
      cleanup();
      reject(err);
    });

    out.on('finish', () => resolve(tmpPath));
    out.on('error', (err) => {
      cleanup();
      reject(err);
    });
  });
}

function isExcelFile(filename?: string | null, mimeType?: string | null) {
  const name = String(filename ?? '').toLowerCase();
  const mime = String(mimeType ?? '').toLowerCase();
  return (
    name.endsWith('.xlsx') ||
    name.endsWith('.xls') ||
    mime.includes('spreadsheetml') ||
    mime.includes('ms-excel') ||
    mime.includes('vnd.ms-excel')
  );
}

function excelFileToCsv(filePath: string, maxDataRows: number): string {
  const workbook = xlsx.readFile(filePath, { sheetRows: maxDataRows + 1 });
  const sheetName = workbook.SheetNames?.[0];
  if (!sheetName) {
    throw new Error('Excel file has no sheets');
  }
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) {
    throw new Error('Failed to read first Excel sheet');
  }
  return xlsx.utils.sheet_to_csv(sheet, { FS: ',', blankrows: false });
}

/**
 * Reads a stream and returns a trimmed sample: header + first N data rows.
 */
export async function trimDelimitedTextToSample(
  stream: Readable,
  maxDataRows: number
): Promise<TrimmedSample> {
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Number.POSITIVE_INFINITY,
  });

  const lines: string[] = [];
  let headerLine: string | null = null;
  let headerAccum: string | null = null;
  let headerLinesRead = 0;
  let dataRows = 0;
  let separator: ',' | '\t' = ',';

  return await new Promise((resolve, reject) => {
    function doneOk() {
      if (!headerLine) {
        reject(new Error('Sample upload is empty (no header line).'));
        return;
      }
      const sampleText = lines.join('\n');
      const headers = parseHeaders(headerLine, separator);
      resolve({ sampleText, headers, dataRowCount: dataRows, separator });
    }

    rl.on('line', (line) => {
      if (headerLine == null) {
        headerLinesRead += 1;
        headerAccum = headerAccum == null ? line : `${headerAccum}\n${line}`;
        const quotesOk = !hasUnclosedQuotes(headerAccum);
        if (!quotesOk && headerLinesRead <= 50) {
          return;
        }
        const fixedHeader = removeReturnsInsideQuotedCells(headerAccum);
        headerLine = fixedHeader;
        separator = detectSeparatorFromHeaderLine(fixedHeader);
        lines.push(fixedHeader);
        return;
      }

      if (dataRows >= maxDataRows) {
        rl.close();
        return;
      }

      lines.push(line);
      dataRows += 1;

      if (dataRows >= maxDataRows) {
        rl.close();
      }
    });

    rl.on('close', () => doneOk());
    rl.on('error', (error) => reject(error));
  });
}

/**
 * Trims a sample upload to header + first N rows.
 * CSV/TXT streams directly. XLS/XLSX converts the first sheet to CSV first.
 */
export async function trimUploadToSample(args: {
  stream: Readable;
  filename?: string | null;
  mimeType?: string | null;
  maxDataRows: number;
}): Promise<TrimmedSample> {
  if (isXlsxUpload(args.filename, args.mimeType)) {
    const tmpPath = await streamToTempFile(
      args.stream,
      XLSX_UPLOAD_MAX_BYTES - 1,
      new XlsxUploadTooLargeError()
    );
    try {
      const csvText = excelFileToCsv(tmpPath, args.maxDataRows);
      return await trimDelimitedTextToSample(Readable.from(csvText), args.maxDataRows);
    } finally {
      await fs.unlink(tmpPath).catch(() => {});
    }
  }

  if (isExcelFile(args.filename, args.mimeType)) {
    const tmpPath = await streamToTempFile(args.stream, EXCEL_UPLOAD_MAX_BYTES);
    try {
      const csvText = excelFileToCsv(tmpPath, args.maxDataRows);
      return await trimDelimitedTextToSample(Readable.from(csvText), args.maxDataRows);
    } finally {
      await fs.unlink(tmpPath).catch(() => {});
    }
  }

  return await trimDelimitedTextToSample(args.stream, args.maxDataRows);
}
