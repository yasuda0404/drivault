/**
 * 閲覧表示の中の画像。
 *
 * - ![[a.png|300]] と ![説明|300](attachments/a.png) は Vault 内の画像として、Drive から取って表示する
 *   (サインインが要るので <img src> に Drive の URL は使えない。Blob を取り、object URL にする)
 * - https:// の画像はそのまま表示する(リファラーは送らない)
 * - 画面に近づいてから読み込む(印刷するときは eager で、画面の外の画像もすぐ読み込む)
 */
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { parseImageAlias } from '../markdown/render';
import type { Entry } from '../vault/db';
import { loadImage, NotSignedInError } from '../vault/images';
import type { LinkIndex } from '../vault/links';
import { authStatus, driveClient, errorText, useAuth } from './auth-store';

/** この距離まで近づいたら読み込み始める */
const ROOT_MARGIN = '400px';

export type ImageProps = ComponentProps<'img'> & {
  'data-target'?: string;
  files: LinkIndex;
  entries: ReadonlyMap<string, Entry>;
  fromPath: string;
  /** 画面に近づくのを待たずに読み込む(印刷用) */
  eager?: boolean;
};

export function VaultImage({ files, entries, fromPath, eager, ...p }: ImageProps) {
  const target = p['data-target'];
  const src = typeof p.src === 'string' ? p.src : '';

  // https:// の画像
  if (!target && /^https?:/i.test(src)) {
    const { alt, width, height } = parseImageAlias(p.alt);
    return (
      <img
        src={src}
        alt={alt ?? ''}
        {...(width ? { width } : {})}
        {...(height ? { height } : {})}
        loading="lazy"
        referrerPolicy="no-referrer"
      />
    );
  }

  // Vault 内の画像
  const id = target ? files.resolve(target, fromPath) : src ? files.resolveRelative(safeDecode(src), fromPath) : null;
  const entry = id ? entries.get(id) : undefined;
  const name = target ?? safeDecode(src);
  const size = target
    ? { alt: p.alt ?? name, width: num(p.width), height: num(p.height) }
    : (() => {
        const a = parseImageAlias(p.alt);
        return { alt: a.alt ?? name, width: a.width, height: a.height };
      })();

  if (!entry) return <span className="image-note unresolved">画像「{name}」が見つかりません</span>;
  return <DriveImage entry={entry} alt={size.alt} width={size.width} height={size.height} eager={!!eager} />;
}

type Loaded = { kind: 'ok'; url: string } | { kind: 'signed-out' } | { kind: 'error'; message: string };

function DriveImage(props: { entry: Entry; alt: string; width: number | undefined; height: number | undefined; eager: boolean }) {
  const { entry, alt, width, height, eager } = props;
  const auth = useAuth();
  const box = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);

  // 画面に近づいたら読み込む
  useEffect(() => {
    const el = box.current;
    if (!el || visible) return;
    if (eager || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setVisible(true), {
      rootMargin: ROOT_MARGIN,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [visible, eager]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let url: string | null = null;
    loadImage(authStatus() === 'signed-in' ? driveClient() : null, entry)
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setLoaded({ kind: 'ok', url });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setLoaded(e instanceof NotSignedInError ? { kind: 'signed-out' } : { kind: 'error', message: errorText(e) });
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [visible, entry.id, entry.revision, attempt]);

  // サインインしたら、表示できなかった画像を取り直す
  useEffect(() => {
    if (auth.status === 'signed-in' && loaded?.kind === 'signed-out') setAttempt((a) => a + 1);
  }, [auth.status, loaded?.kind]);

  const style = width ? { width: `min(${width}px, 100%)` } : undefined;

  if (loaded?.kind === 'ok') {
    return (
      <span ref={box} className="drive-image">
        <img
          src={loaded.url}
          alt={alt}
          title={entry.path}
          {...(width ? { width } : {})}
          {...(height ? { height } : {})}
          onError={() => setLoaded({ kind: 'error', message: 'このブラウザでは表示できない形式です' })}
        />
      </span>
    );
  }

  return (
    <span
      ref={box}
      className="drive-image placeholder"
      style={style}
      title={entry.path}
      // 読み込み中の印(印刷の前に、読み込み終わるのを待つため)
      {...(loaded === null ? { 'data-loading': '' } : {})}
    >
      {loaded?.kind === 'signed-out' ? (
        <>画像「{entry.name}」はサインインすると表示されます</>
      ) : loaded?.kind === 'error' ? (
        <>
          画像「{entry.name}」を表示できません — {loaded.message}{' '}
          <button type="button" className="link-button" onClick={() => setAttempt((a) => a + 1)}>
            再読み込み
          </button>
        </>
      ) : (
        <>画像を読み込み中… {entry.name}</>
      )}
    </span>
  );
}

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
