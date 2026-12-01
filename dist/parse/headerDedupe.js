export function dedupeHeadersPreserveOrder(headers) {
    const seen = new Map();
    return headers.map((raw) => {
        const header = String(raw ?? '');
        const next = (seen.get(header) ?? 0) + 1;
        seen.set(header, next);
        if (next === 1) {
            return header;
        }
        return `${header}_${next}`;
    });
}
