/**
 * Vault にする Drive フォルダを選ぶ画面。
 *
 * フォルダ ID をブラウザのパスワードマネージャーに保存できるよう、ログインフォームの形にしている
 * (「Vault の名前」= ユーザー名、「フォルダ ID」= パスワード)。別の端末でも、保存した ID を自動入力で呼び出せる。
 * - Chrome・Edge など: 確認が済んだら Credential Management API で保存を促す
 * - Safari・Firefox など: フォームの送信を見て、ブラウザが保存を促す
 */
import { useState } from 'react';
import { FOLDER_MIME } from '../drive';
import { setVaultSetting, type VaultSetting } from '../vault/db';
import { normalizeFolderInput, parseFolderId } from '../vault/folder';
import { driveClient, ensureFreshToken, errorText, useAuth } from './auth-store';

export function VaultSetup(props: {
  current: VaultSetting | null;
  onDone: () => void;
  onCancel: (() => void) | null;
}) {
  const auth = useAuth();
  const [label, setLabel] = useState(props.current?.name ?? '');
  const [input, setInput] = useState(props.current?.folderId ?? '');
  const [reveal, setReveal] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const signedIn = auth.status === 'signed-in';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const id = parseFolderId(input);
    if (!id) return;
    setChecking(true);
    setMessage(null);
    ensureFreshToken()
      .then(() => driveClient().getMetadata(id))
      .then(async (f) => {
        if (f.mimeType !== FOLDER_MIME) {
          setMessage(`「${f.name}」はフォルダではありません`);
          return;
        }
        await setVaultSetting({ folderId: f.id, name: f.name });
        rememberFolder(label.trim() || f.name, f.id);
        props.onDone();
      })
      .catch((err: unknown) => setMessage(`確認できませんでした — ${errorText(err)}`))
      .finally(() => setChecking(false));
  };

  return (
    <form className="vault-setup" onSubmit={submit} autoComplete="on">
      <h1>Vault を選ぶ</h1>
      <p>
        ノートを入れる Google ドライブのフォルダを指定します。フォルダを Drive で開いたときの URL か、その末尾の ID
        を貼ってください。
      </p>

      <label htmlFor="vault-label">Vault の名前(任意)</label>
      <input
        id="vault-label"
        name="username"
        type="text"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="空ならフォルダ名"
        autoComplete="username"
        spellCheck={false}
      />

      <label htmlFor="vault-folder">フォルダの URL または ID</label>
      <div className="secret-field">
        <input
          id="vault-folder"
          name="password"
          type={reveal ? 'text' : 'password'}
          value={input}
          // URL を貼ったら ID に置き換える(パスワードとして保存されるのを ID にする)
          onChange={(e) => setInput(normalizeFolderInput(e.target.value))}
          placeholder="https://drive.google.com/drive/folders/…"
          autoComplete="current-password"
          spellCheck={false}
          autoCapitalize="off"
        />
        <button
          type="button"
          className="secondary"
          onClick={() => setReveal((r) => !r)}
          aria-pressed={reveal}
          aria-controls="vault-folder"
        >
          {reveal ? '隠す' : '表示'}
        </button>
      </div>
      <p className="hint">
        フォルダ ID はパスワードとしてブラウザに保存できます。保存しておくと、別の端末でも入力欄から呼び出せます。
      </p>

      <div className="row">
        <button type="submit" className="primary" disabled={!signedIn || checking || !input.trim()}>
          {checking ? '確認中…' : 'このフォルダを使う'}
        </button>
        {props.onCancel && (
          <button type="button" className="secondary" onClick={props.onCancel}>
            やめる
          </button>
        )}
      </div>
      {!signedIn && <p className="hint">先に右上の「Google でサインイン」を押してください。</p>}
      {message && <p className="error">{message}</p>}
    </form>
  );
}

/** Credential Management API の PasswordCredential(Chromium 系だけにある) */
type PasswordCredentialCtor = new (data: { id: string; password: string; name?: string }) => Credential;

/** 確認が済んだフォルダ ID を、パスワードとして保存するようブラウザに促す(対応していなければ何もしない) */
function rememberFolder(name: string, folderId: string): void {
  const Ctor = (window as unknown as { PasswordCredential?: PasswordCredentialCtor }).PasswordCredential;
  if (!Ctor || !navigator.credentials) return;
  navigator.credentials.store(new Ctor({ id: name, password: folderId, name })).catch(() => {
    // 保存を断られた・使えない環境では何もしない
  });
}
