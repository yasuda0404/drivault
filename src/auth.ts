/**
 * Google Identity Services(GIS)のトークン方式で Drive のアクセストークンを得る。
 *
 * - リフレッシュトークンは得られない(ブラウザだけで動くアプリのため)。
 *   アクセストークンは約 1 時間で切れるので、切れる前に request() で取り直す。
 * - request() はポップアップを開くことがあるので、ボタンのクリックなど
 *   ユーザー操作の中から(await を挟まずに)呼ぶ。
 */

const GIS_SRC = 'https://accounts.google.com/gsi/client';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';

/** 期限のこの秒数前からは「切れかけ」とみなして取り直す */
const REFRESH_MARGIN_SEC = 5 * 60;

let gisLoading: Promise<void> | null = null;

export function loadGis(): Promise<void> {
  gisLoading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GIS_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoading = null;
      reject(new Error('Google Identity Services を読み込めませんでした'));
    };
    document.head.append(script);
  });
  return gisLoading;
}

type Pending = { resolve: () => void; reject: (e: Error) => void };

export class Auth {
  private client: google.accounts.oauth2.TokenClient | null = null;
  private token: string | null = null;
  private expiresAt = 0;
  private pending: Pending | null = null;

  constructor(private readonly clientId: string) {}

  async init(): Promise<void> {
    await loadGis();
    this.client = google.accounts.oauth2.initTokenClient({
      client_id: this.clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => this.onToken(resp),
      error_callback: (err) => this.settle(new Error(`認可に失敗しました(${err.type})`)),
    });
  }

  /** ユーザー操作の中から呼ぶ。初回は同意画面、2 回目以降は通常そのまま閉じる */
  request(prompt: '' | 'consent' = ''): Promise<void> {
    if (!this.client) {
      return Promise.reject(new Error('Auth.init() の前に呼ばれました'));
    }
    if (this.pending) {
      this.pending.reject(new Error('新しい認可要求で置き換えられました'));
    }
    const done = new Promise<void>((resolve, reject) => {
      this.pending = { resolve, reject };
    });
    this.client.requestAccessToken({ prompt });
    return done;
  }

  /** 有効なトークン。無い・切れているなら例外 */
  accessToken(): string {
    if (!this.token || Date.now() >= this.expiresAt) {
      throw new Error('アクセストークンがありません。サインインしてください');
    }
    return this.token;
  }

  /** 残り秒数(トークンが無ければ 0) */
  expiresInSec(): number {
    return this.token ? Math.max(0, Math.floor((this.expiresAt - Date.now()) / 1000)) : 0;
  }

  needsRefresh(): boolean {
    return this.expiresInSec() < REFRESH_MARGIN_SEC;
  }

  signOut(): void {
    if (this.token) {
      google.accounts.oauth2.revoke(this.token, () => {});
    }
    this.token = null;
    this.expiresAt = 0;
  }

  private onToken(resp: google.accounts.oauth2.TokenResponse): void {
    const error = (resp as { error?: string; error_description?: string }).error;
    if (error) {
      this.settle(new Error(`認可に失敗しました(${error})`));
      return;
    }
    if (!google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
      this.settle(new Error('Drive へのアクセスが許可されませんでした'));
      return;
    }
    this.token = resp.access_token;
    this.expiresAt = Date.now() + Number(resp.expires_in) * 1000;
    this.settle(null);
  }

  private settle(error: Error | null): void {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;
    if (error) pending.reject(error);
    else pending.resolve();
  }
}
