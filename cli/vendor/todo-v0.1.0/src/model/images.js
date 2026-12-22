// Image URLs that annotate tasks and people. Only https: URLs and small
// data:image URLs are accepted; everything else becomes a diagnostic.
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)(?:;base64)?,/i;
export const MAX_DATA_URL = 64 * 1024;

export function checkImageURL(value) {
  if (typeof value !== 'string' || !value.trim()) return { ok: false, message: 'Image URL is empty.' };
  const text = value.trim();
  if (DATA_IMAGE.test(text)) return text.length <= MAX_DATA_URL ? { ok: true, url: text } : { ok: false, message: `Data image URLs are limited to ${MAX_DATA_URL / 1024} KiB.` };
  let url;
  try { url = new URL(text); } catch { return { ok: false, message: `Not a valid image URL: ${text.slice(0, 80)}` }; }
  if (url.protocol !== 'https:') return { ok: false, message: `Image URLs must use https: (${url.protocol} given).` };
  if (url.username || url.password) return { ok: false, message: 'Image URLs cannot contain credentials.' };
  return { ok: true, url: url.href };
}
