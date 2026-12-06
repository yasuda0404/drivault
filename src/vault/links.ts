/**
 * [[wikilink]] のリンク先を、Vault のノートに解決する(副作用なし)。
 *
 * 簡易版(MVP): ノート名(.md なし、大文字小文字を区別しない)かパスで探す。
 * 同じ名前が複数あるときは、リンク元と同じフォルダ → パスが短いもの の順に選ぶ。
 * 別名(aliases)・見出しへの移動・添付ファイルはフェーズ 2 で扱う。
 */

export interface LinkableNote {
  id: string;
  /** Vault のルートからのパス(例: "projects/drivault 開発.md") */
  path: string;
}

const stripMd = (s: string) => s.replace(/\.md$/i, '');
const key = (s: string) => stripMd(s).normalize('NFC').toLowerCase();
const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export class LinkIndex {
  private readonly byName = new Map<string, LinkableNote[]>();
  private readonly byPath = new Map<string, LinkableNote>();

  constructor(notes: readonly LinkableNote[]) {
    for (const n of notes) {
      this.byPath.set(key(n.path), n);
      const name = key(baseOf(n.path));
      const list = this.byName.get(name);
      if (list) list.push(n);
      else this.byName.set(name, [n]);
    }
  }

  /**
   * [テキスト](../other.md) のような相対パスのリンク先。リンク元のフォルダから解決し、
   * 見つからなければ wikilink と同じ探し方をする。
   */
  resolveRelative(href: string, fromPath: string): string | null {
    const joined = joinPath(dirOf(fromPath), href);
    if (joined) {
      const exact = this.byPath.get(key(joined));
      if (exact) return exact.id;
    }
    return this.resolve(href.replace(/^(\.\.?\/)+/, ''), fromPath);
  }

  /** リンク先のノート ID。見つからなければ null */
  resolve(target: string, fromPath = ''): string | null {
    const t = target.trim().replace(/^\/+/, '');
    if (!t) return null;
    if (t.includes('/')) {
      const exact = this.byPath.get(key(t));
      if (exact) return exact.id;
      // "folder/note" のようにパスの末尾だけを書いた場合
      const suffix = `/${key(t)}`;
      const candidates = [...this.byPath.entries()].filter(([p]) => p.endsWith(suffix)).map(([, n]) => n);
      return pick(candidates, fromPath)?.id ?? null;
    }
    return pick(this.byName.get(key(t)) ?? [], fromPath)?.id ?? null;
  }
}

function pick(candidates: readonly LinkableNote[], fromPath: string): LinkableNote | undefined {
  if (candidates.length <= 1) return candidates[0];
  const dir = dirOf(fromPath);
  return (
    candidates.find((n) => dirOf(n.path) === dir) ??
    [...candidates].sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path))[0]
  );
}

/** "a/b/" と "../c.md" → "a/c.md"。ルートより上に出たら null */
export function joinPath(dir: string, rel: string): string | null {
  const out: string[] = [];
  for (const part of `${dir}${rel}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join('/');
}
