/** Only plain http(s) and mailto links may be clicked. Blocks javascript:, data:, vbscript:, file:. */
export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const u = new URL(value.trim(), window.location.origin);
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
