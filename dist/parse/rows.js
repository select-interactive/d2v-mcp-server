import readline from 'node:readline';
import xlsx from 'xlsx';
import { dedupeHeadersPreserveOrder } from './headerDedupe.js';
import { createCsvPhysicalRecordState, detectSeparatorFromHeaderLine, feedCsvPhysicalLine, flushCsvPhysicalRecord, parseHeaders, splitDelimitedRecord, } from './sample.js';
const EXCEL_UPLOAD_BUFFER_MAX_BYTES = 52 * 1024 * 1024;
/** Matches convert/import: skip first data row after header (legacy template artifact). */
const LEGACY_FIRST_DATA_ROW_SKIPPED = true;
function isExcelFile(filename) {
    const name = String(filename ?? '').toLowerCase();
    return name.endsWith('.xlsx') || name.endsWith('.xls');
}
async function readStreamToBufferWithLimit(stream, maxBytes) {
    const chunks = [];
    let total = 0;
    return await new Promise((resolve, reject) => {
        stream.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                stream.destroy();
                reject(new Error(`File too large to buffer (${maxBytes} bytes max)`));
                return;
            }
            chunks.push(Buffer.from(chunk));
        });
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
    });
}
function rowFromCells(headers, cells) {
    const row = {};
    for (let i = 0; i < headers.length; i++) {
        row[headers[i]] = cells[i] ?? '';
    }
    return row;
}
async function* excelBufferToRowIterator(buffer) {
    const workbook = xlsx.read(buffer, {
        type: 'buffer',
        cellDates: false,
        cellNF: false,
        cellStyles: false,
        sheetStubs: false,
    });
    const sheetName = workbook.SheetNames?.[0];
    if (!sheetName) {
        return;
    }
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) {
        return;
    }
    const rows = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
    if (rows.length === 0) {
        return;
    }
    const rawHeader = rows[0];
    if (!Array.isArray(rawHeader)) {
        return;
    }
    const headers = dedupeHeadersPreserveOrder(rawHeader.map((header, idx) => {
        const trimmed = String(header ?? '').trim();
        return trimmed.length > 0 ? trimmed : `Column_${idx + 1}`;
    }));
    for (let rowIndex = 1; rowIndex < rows.length; rowIndex++) {
        const cells = rows[rowIndex];
        if (!Array.isArray(cells)) {
            continue;
        }
        yield rowFromCells(headers, cells.map((cell) => String(cell ?? '')));
    }
}
async function* delimitedStreamRowIterator(stream) {
    const rl = readline.createInterface({
        input: stream,
        crlfDelay: Number.POSITIVE_INFINITY,
    });
    const recordState = createCsvPhysicalRecordState();
    let headers = null;
    let separator = ',';
    const consumeRecord = function* consume(record) {
        if (headers == null) {
            separator = detectSeparatorFromHeaderLine(record);
            headers = dedupeHeadersPreserveOrder(parseHeaders(record, separator));
            return;
        }
        if (!record.trim()) {
            return;
        }
        yield rowFromCells(headers, splitDelimitedRecord(record, separator));
    };
    for await (const line of rl) {
        const record = feedCsvPhysicalLine(recordState, line);
        if (record == null) {
            continue;
        }
        yield* consumeRecord(record);
    }
    const trailing = flushCsvPhysicalRecord(recordState);
    if (trailing != null) {
        yield* consumeRecord(trailing);
    }
}
/** Processable data rows (after header + optional legacy first-data-row skip). */
export async function* iterateProcessableUploadRows(args) {
    const stream = await args.downloadStream();
    const rowIterator = isExcelFile(args.filename)
        ? excelBufferToRowIterator(await readStreamToBufferWithLimit(stream, EXCEL_UPLOAD_BUFFER_MAX_BYTES))
        : delimitedStreamRowIterator(stream);
    const skipLegacy = (args.skipLegacyFirstRow ?? true) && LEGACY_FIRST_DATA_ROW_SKIPPED;
    let skippedLegacyRow = false;
    let processableIndex = -1;
    for await (const rawRow of rowIterator) {
        if (skipLegacy && !skippedLegacyRow) {
            skippedLegacyRow = true;
            continue;
        }
        if (!rawRow || Object.keys(rawRow).length === 0) {
            continue;
        }
        processableIndex++;
        yield { processableIndex, rawRow };
    }
}
