/**
 * Vault にする Drive フォルダの指定(URL か ID)を扱う。
 */

/** Drive のファイル・フォルダ ID に使われる文字 */
const ID = '[\\w-]+';
const PATTERNS = [new RegExp(`/folders/(${ID})`), new RegExp(`[?&]id=(${ID})`)];

/**
 * URL を貼られても ID だけを取り出す。
 * - https://drive.google.com/drive/folders/<ID>(/u/0/ や ?usp=sharing 付きも)
 * - https://drive.google.com/open?id=<ID>
 * 当てはまらなければ、前後の空白を除いた入力をそのまま返す
 */
export function parseFolderId(input: string): string {
  const raw = input.trim();
  for (const p of PATTERNS) {
    const m = raw.match(p)?.[1];
    if (m) return m;
  }
  return raw;
}

/**
 * 入力欄に URL が貼られたら ID に置き換える(パスワードとして保存されるのを ID にするため)。
 * URL でなければ入力中の値に手を加えない
 */
export function normalizeFolderInput(value: string): string {
  return /^\s*https?:\/\//i.test(value) && PATTERNS.some((p) => p.test(value)) ? parseFolderId(value) : value;
}
