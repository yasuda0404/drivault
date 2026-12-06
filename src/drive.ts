/**
 * Google Drive REST API v3 の薄いクライアント(fetch を直接使う)。
 * 1 回の論理リクエストごとに所要時間を RequestRecord として通知する(計測用)。
 */

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const MARKDOWN_MIME = 'text/markdown';

/** 一覧で取るメタデータ。必要なものだけに絞って応答を小さくする */
const FILE_FIELDS = 'id,name,mimeType,parents,modifiedTime,md5Checksum,size,version,trashed';

const MAX_RETRIES = 5;

/** これ以下は multipart で 1 回に送る。超えたら resumable(Drive の multipart の上限は 5MB) */
export const SIMPLE_UPLOAD_LIMIT = 5 * 1024 * 1024;

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  modifiedTime?: string;
  md5Checksum?: string;
  size?: string;
  version?: string;
  trashed?: boolean;
}

export interface FileList {
  files: DriveFile[];
  nextPageToken?: string;
}

export interface ChangeList {
  changes: { fileId?: string; removed?: boolean; file?: DriveFile }[];
  nextPageToken?: string;
  newStartPageToken?: string;
}

export interface RequestRecord {
  /** 計測の分類(list / get / update / create など) */
  kind: string;
  /** 再試行を含めた所要時間(ミリ秒) */
  ms: number;
  /** 最後の応答の HTTP ステータス(通信エラーは 0) */
  status: number;
  /** 受信した本文のバイト数(概算) */
  bytes: number;
  retries: number;
}

export class DriveError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'DriveError';
  }
}

/** Drive の検索クエリ用に文字列をエスケープする */
export function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function isRetryable(status: number, reason: string): boolean {
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) return true;
  return status === 403 && (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * アクセストークンの渡し方。
 * - header: Authorization ヘッダ(標準)。ブラウザは CORS のプリフライト(OPTIONS)を送る
 * - query: URL の access_token パラメータ(計測の比較用)。GET はプリフライトの要らない
 *   単純リクエストになる。トークンが URL に載るので、本番では使わない
 */
export type AuthMode = 'header' | 'query';

/** fetch に渡す URL と headers を、トークンの渡し方に合わせて組み立てる */
export function withAuth(
  url: string,
  headers: Record<string, string>,
  token: string,
  mode: AuthMode,
): { url: string; headers: Record<string, string> } {
  if (mode === 'query') {
    const u = new URL(url);
    u.searchParams.set('access_token', token);
    return { url: u.toString(), headers };
  }
  return { url, headers: { ...headers, Authorization: `Bearer ${token}` } };
}

export class DriveClient {
  constructor(
    private readonly getToken: () => string,
    private readonly onRecord: (r: RequestRecord) => void = () => {},
    private readonly authMode: AuthMode = 'header',
  ) {}

  listChildren(folderId: string, pageToken?: string): Promise<FileList> {
    const params = new URLSearchParams({
      q: `${quote(folderId)} in parents and trashed = false`,
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      pageSize: '1000',
    });
    if (pageToken) params.set('pageToken', pageToken);
    return this.json<FileList>('list', `${API}/files?${params}`);
  }

  getMetadata(fileId: string): Promise<DriveFile> {
    return this.json<DriveFile>('meta', `${API}/files/${fileId}?fields=${FILE_FIELDS}`);
  }

  getContent(fileId: string): Promise<string> {
    return this.text('get', `${API}/files/${fileId}?alt=media`);
  }

  /** 画像などのファイルの中身をそのまま取る */
  getBlob(fileId: string): Promise<Blob> {
    return this.request('blob', `${API}/files/${fileId}?alt=media`, {}, async (res) => {
      const blob = await res.blob();
      return { value: blob, bytes: blob.size };
    });
  }

  updateContent(fileId: string, body: string): Promise<DriveFile> {
    return this.json<DriveFile>('update', `${UPLOAD}/files/${fileId}?uploadType=media&fields=${FILE_FIELDS}`, {
      method: 'PATCH',
      headers: { 'Content-Type': MARKDOWN_MIME },
      body,
    });
  }

  createFolder(name: string, parentId: string): Promise<DriveFile> {
    return this.json<DriveFile>('create-folder', `${API}/files?fields=${FILE_FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
  }

  /** テキストファイルを作る(multipart で 1 リクエスト) */
  createFile(name: string, parentId: string, content: string, mimeType = MARKDOWN_MIME): Promise<DriveFile> {
    const boundary = `drivault-${crypto.randomUUID()}`;
    const metadata = JSON.stringify({ name, mimeType, parents: [parentId] });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}; charset=UTF-8\r\n\r\n${content}\r\n` +
      `--${boundary}--`;
    return this.json<DriveFile>('create', `${UPLOAD}/files?uploadType=multipart&fields=${FILE_FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  /**
   * 画像などのファイルを作る。SIMPLE_UPLOAD_LIMIT 以下は multipart で 1 回、超えたら resumable で送る
   * (resumable は途中で切れたら最初から送り直す)
   */
  async uploadFile(name: string, parentId: string, data: Blob, mimeType: string): Promise<DriveFile> {
    const metadata = JSON.stringify({ name, mimeType, parents: [parentId] });
    if (data.size <= SIMPLE_UPLOAD_LIMIT) {
      const boundary = `drivault-${crypto.randomUUID()}`;
      const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        data,
        `\r\n--${boundary}--`,
      ]);
      return this.json<DriveFile>('upload', `${UPLOAD}/files?uploadType=multipart&fields=${FILE_FIELDS}`, {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      });
    }
    const session = await this.request(
      'upload-start',
      `${UPLOAD}/files?uploadType=resumable&fields=${FILE_FIELDS}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(data.size),
        },
        body: metadata,
      },
      async (res) => {
        await res.text();
        const location = res.headers.get('Location');
        if (!location) throw new Error('アップロード先の URL を受け取れませんでした');
        return { value: location, bytes: 0 };
      },
    );
    return this.request('upload', session, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: data }, async (res) => {
      const body = await res.text();
      return { value: JSON.parse(body) as DriveFile, bytes: body.length };
    });
  }

  /** 名前を変える(同じフォルダのまま) */
  rename(fileId: string, name: string): Promise<DriveFile> {
    return this.json<DriveFile>('rename', `${API}/files/${fileId}?fields=${FILE_FIELDS}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  }

  /** 別のフォルダへ移す */
  move(fileId: string, newParentId: string, oldParentId: string): Promise<DriveFile> {
    const params = new URLSearchParams({ addParents: newParentId, removeParents: oldParentId, fields: FILE_FIELDS });
    return this.json<DriveFile>('move', `${API}/files/${fileId}?${params}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  }

  /** ゴミ箱へ移す(完全削除はしない) */
  trash(fileId: string): Promise<DriveFile> {
    return this.json<DriveFile>('trash', `${API}/files/${fileId}?fields=${FILE_FIELDS}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }

  /** 親フォルダ直下から名前で 1 件探す */
  async findChild(parentId: string, name: string, mimeType?: string): Promise<DriveFile | null> {
    let q = `${quote(parentId)} in parents and name = ${quote(name)} and trashed = false`;
    if (mimeType) q += ` and mimeType = ${quote(mimeType)}`;
    const params = new URLSearchParams({ q, fields: `files(${FILE_FIELDS})`, pageSize: '10' });
    const list = await this.json<FileList>('find', `${API}/files?${params}`);
    return list.files[0] ?? null;
  }

  async getStartPageToken(): Promise<string> {
    const r = await this.json<{ startPageToken: string }>('changes-token', `${API}/changes/startPageToken`);
    return r.startPageToken;
  }

  listChanges(pageToken: string): Promise<ChangeList> {
    const params = new URLSearchParams({
      pageToken,
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
      includeRemoved: 'true',
      spaces: 'drive',
      pageSize: '1000',
    });
    return this.json<ChangeList>('changes', `${API}/changes?${params}`);
  }

  private async json<T>(kind: string, url: string, init?: RequestInit): Promise<T> {
    return JSON.parse(await this.text(kind, url, init)) as T;
  }

  private text(kind: string, url: string, init: RequestInit = {}): Promise<string> {
    return this.request(kind, url, init, async (res) => {
      const body = await res.text();
      return { value: body, bytes: body.length };
    });
  }

  /** 再試行つきで fetch し、成功した応答を read で読む */
  private async request<T>(
    kind: string,
    url: string,
    init: RequestInit,
    read: (res: Response) => Promise<{ value: T; bytes: number }>,
  ): Promise<T> {
    const started = performance.now();
    let retries = 0;
    for (;;) {
      let status = 0;
      let reason = '';
      let message = '';
      try {
        const req = withAuth(url, { ...(init.headers as Record<string, string> | undefined) }, this.getToken(), this.authMode);
        const res = await fetch(req.url, { ...init, headers: req.headers });
        status = res.status;
        if (res.ok) {
          const { value, bytes } = await read(res);
          this.onRecord({ kind, ms: performance.now() - started, status, bytes, retries });
          return value;
        }
        ({ reason, message } = parseError(await res.text()));
      } catch (e) {
        if (e instanceof Error && e.message.includes('アクセストークン')) throw e;
        message = e instanceof Error ? e.message : String(e);
      }
      // 通信エラー(status 0)は CORS の拒否のように何度やっても同じことが多いので、やり直しは 1 回だけ
      const limit = status === 0 ? 1 : MAX_RETRIES;
      if (retries < limit && (status === 0 || isRetryable(status, reason))) {
        // 指数バックオフ+ゆらぎ(1s, 2s, 4s, ...)
        await sleep(1000 * 2 ** retries + Math.random() * 500);
        retries++;
        continue;
      }
      this.onRecord({ kind, ms: performance.now() - started, status, bytes: 0, retries });
      throw new DriveError(status, reason, `Drive API エラー ${status} ${reason}: ${message}`);
    }
  }
}

function parseError(body: string): { reason: string; message: string } {
  try {
    const err = (JSON.parse(body) as { error?: { message?: string; errors?: { reason?: string }[] } }).error;
    return { reason: err?.errors?.[0]?.reason ?? '', message: err?.message ?? body.slice(0, 200) };
  } catch {
    return { reason: '', message: body.slice(0, 200) };
  }
}
