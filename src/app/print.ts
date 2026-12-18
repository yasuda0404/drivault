/**
 * ノートの印刷の手伝い。
 * 閲覧表示(編集中は後から読み込む)と、Drive から非同期に取る画像が揃うのを待ってから、印刷ダイアログを開く。
 */

/** 待つ上限。これを過ぎたら、読み込めていない画像は置き換えの文のまま印刷する */
const IMAGE_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

/**
 * 閲覧表示(.preview)が描かれ、その中の画像がすべて読み込み終わる(または失敗する)まで待つ。
 * 閲覧表示は遅れて描かれることがある(コードの読み込み待ち)ので、root は毎回取り直す
 */
export async function waitForPrintable(getRoot: () => HTMLElement | null, timeoutMs = IMAGE_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const root = getRoot();
    if (!root?.querySelector('.preview')) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      continue;
    }
    // Drive の画像の「読み込み中…」の置き換えが残っていないか、<img> がまだ読み込み中でないか
    const loading = [...root.querySelectorAll('.drive-image.placeholder')].some((el) => el.hasAttribute('data-loading'));
    const pending = [...root.querySelectorAll('img')].some((img) => !img.complete);
    if (!loading && !pending) return;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
