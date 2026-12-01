import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { parseUploadFileMeta } from './parse/fileMeta.js';
import { iterateProcessableUploadRows } from './parse/rows.js';
const DISTINCT_CAP = 200;
export async function scanCountyMaster(filePath) {
    const buffer = await readFile(filePath);
    const filename = basename(filePath);
    const meta = await parseUploadFileMeta({
        stream: Readable.from(buffer),
        filename,
    });
    const counts = new Map();
    for (const header of meta.headers) {
        counts.set(header, { nonBlank: 0, distinct: new Set(), truncated: false });
    }
    let dataRows = 0;
    for await (const { rawRow } of iterateProcessableUploadRows({
        filename,
        downloadStream: async () => Readable.from(buffer),
        skipLegacyFirstRow: false,
    })) {
        dataRows += 1;
        for (const header of meta.headers) {
            const value = String(rawRow[header] ?? '').trim();
            if (!value) {
                continue;
            }
            const acc = counts.get(header);
            if (!acc) {
                continue;
            }
            acc.nonBlank += 1;
            if (acc.distinct.size < DISTINCT_CAP) {
                acc.distinct.add(value);
            }
            else if (!acc.distinct.has(value)) {
                acc.truncated = true;
            }
        }
    }
    return {
        path: filePath,
        originalFileName: filename,
        headerDedupe: 'first-kept-then-_2',
        headers: meta.headers,
        dataRows,
        voterCount: meta.voterCount,
        columns: meta.headers.map((header) => {
            const acc = counts.get(header);
            return {
                header,
                nonBlank: acc?.nonBlank ?? 0,
                distinctCount: acc?.distinct.size ?? 0,
                distinctTruncated: Boolean(acc?.truncated),
                distinctValues: [...(acc?.distinct ?? [])],
            };
        }),
    };
}
