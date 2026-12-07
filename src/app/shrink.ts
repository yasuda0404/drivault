/**
 * アップロード前に、大きな写真を縮小する(設定で有効にしたときだけ)。
 *
 * - 対象は JPEG・PNG・WebP。GIF(動き)・SVG・HEIC(多くのブラウザで読めない)はそのまま
 * - 長辺が max を超えるものだけ縮める。縮めたほうが大きくなるならそのまま
 * - 描き直すので、撮影日時や位置情報などのメタデータは残らない(向きは反映したうえで描く)
 */

const SHRINKABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);
const QUALITY = 0.9;

/** 長辺を max に収めた大きさ。縮める必要が無ければ null */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } | null {
  const long = Math.max(width, height);
  if (long <= max || long === 0) return null;
  const scale = max / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function shrinkImage(file: Blob, mimeType: string, max: number): Promise<Blob> {
  if (!SHRINKABLE.has(mimeType) || typeof createImageBitmap !== 'function') return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file;
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height, max);
    if (!size) return file;
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mimeType, QUALITY));
    return out && out.size < file.size ? out : file;
  } finally {
    bitmap.close();
  }
}
