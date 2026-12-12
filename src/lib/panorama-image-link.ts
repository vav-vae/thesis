/** Only expose image locations our viewer can use, not arbitrary navigation schemes. */
export function panoramaImageHref(source: string): string | undefined {
  const value = source.trim();
  if (/[\u0000-\u0020\u007f]/.test(value)) return undefined;
  if (/^\/(?![/\\])/.test(value) && !value.includes("\\")) return value;
  try {
    const url = new URL(value);
    if (url.username || url.password) return undefined;
    if (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
      return url.href;
    }
  } catch {}
}
