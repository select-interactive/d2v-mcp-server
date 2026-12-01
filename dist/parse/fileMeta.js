import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import xlsx from 'xlsx';
import { dedupeHeadersPreserveOrder } from './headerDedupe.js';
import { trimDelimitedTextToSample, trimUploadToSample } from './sample.js';
function isExcelFile(filename, mimeType) {
    const name = String(filename ?? '').toLowerCase();
    const mime = String(mimeType ?? '').toLowerCase();
    return (name.endsWith('.xlsx') ||
        name.endsWith('.xls') ||
        mime.includes('spreadsheetml') ||
        mime.includes('ms-excel') ||
        mime.includes('vnd.ms-excel'));
}
async function streamToTempFile(stream, maxBytes) {
    const tmpPath = join(tmpdir(), `county-hub-${randomUUID()}`);
    const out = createWriteStream(tmpPath);
    let total = 0;
    return await new Promise((resolve, reject) => {
        const cleanup = () => {
            fs.unlink(tmpPath).catch(() => { });
        };
        stream.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                stream.destroy();
                out.destroy();
                cleanup();
                reject(new Error(`File too large (${maxBytes} bytes max)`));
                return;
            }
            if (!out.write(chunk)) {
                stream.pause();
                out.once('drain', () => stream.resume());
            }
        });
        stream.on('end', () => out.end());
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
async function countDelimitedDataRows(stream) {
    const rl = readline.createInterface({
        input: stream,
        crlfDelay: Number.POSITIVE_INFINITY,
    });
    let sawHeader = false;
    let dataRows = 0;
    return await new Promise((resolve, reject) => {
        rl.on('line', (line) => {
            if (!sawHeader) {
                sawHeader = true;
                return;
            }
            if (String(line).trim().length > 0) {
                dataRows += 1;
            }
        });
        rl.on('close', () => resolve(dataRows));
        rl.on('error', reject);
    });
}
async function countExcelDataRows(filePath) {
    const workbook = xlsx.readFile(filePath, { cellDates: false });
    const sheetName = workbook.SheetNames?.[0];
    if (!sheetName) {
        return 0;
    }
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) {
        return 0;
    }
    const ref = sheet['!ref'];
    if (!ref) {
        return 0;
    }
    const range = xlsx.utils.decode_range(ref);
    return Math.max(0, range.e.r - range.s.r);
}
async function headersFromSample(headers) {
    return dedupeHeadersPreserveOrder(headers);
}
/** Parse headers and count data rows (total physical rows minus header). */
export async function parseUploadFileMeta(args) {
    const maxBytes = 2 * 1024 * 1024 * 1024;
    if (isExcelFile(args.filename, args.mimeType)) {
        const tmpPath = await streamToTempFile(args.stream, maxBytes);
        try {
            const headerSample = await trimUploadToSample({
                stream: createReadStream(tmpPath),
                filename: args.filename,
                mimeType: args.mimeType,
                maxDataRows: 0,
            });
            const headers = await headersFromSample(headerSample.headers);
            const voterCount = await countExcelDataRows(tmpPath);
            return {
                headers,
                voterCount,
                headersJson: JSON.stringify(headers),
            };
        }
        finally {
            await fs.unlink(tmpPath).catch(() => { });
        }
    }
    const teeBuffer = [];
    await new Promise((resolve, reject) => {
        args.stream.on('data', (chunk) => {
            teeBuffer.push(chunk);
        });
        args.stream.on('end', () => resolve());
        args.stream.on('error', reject);
    });
    const full = Buffer.concat(teeBuffer);
    const headerSample = await trimDelimitedTextToSample(Readable.from(full), 0);
    const headers = await headersFromSample(headerSample.headers);
    const voterCount = await countDelimitedDataRows(Readable.from(full));
    return {
        headers,
        voterCount,
        headersJson: JSON.stringify(headers),
    };
}
