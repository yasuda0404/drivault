/** 表示できる画像の拡張子(Obsidian と同じもの+avif・heic)。描画の仕組みを読み込まずに使えるよう分けておく */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path.trim());
}
