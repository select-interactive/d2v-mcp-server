export function dedupeHeadersPreserveOrder(headers: string[]): string[] {
  const seen = new Map<string, number>();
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
