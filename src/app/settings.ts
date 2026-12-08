/**
 * 画面の設定(この端末のブラウザに保存する)。
 */
import { useSyncExternalStore } from 'react';

/** 画面の色。auto は OS(macOS・Windows など)の設定に合わせる */
export type Theme = 'auto' | 'light' | 'dark';
export const THEMES: readonly Theme[] = ['auto', 'light', 'dark'];

export interface Settings {
  theme: Theme;
  /** 編集画面で、画像のリンクの下に画像を表示する */
  editorImages: boolean;
  /** 大きな写真を縮小してからアップロードする */
  shrinkImages: boolean;
  /** 縮小するときの長辺(px) */
  shrinkMaxPx: number;
}

export const SHRINK_SIZES = [1280, 1920, 2560, 3840] as const;

const DEFAULTS: Settings = { theme: 'auto', editorImages: true, shrinkImages: false, shrinkMaxPx: 2560 };
const KEY = 'drivault.settings';

function load(): Settings {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const o = v && typeof v === 'object' ? (v as Partial<Settings>) : {};
    return {
      theme: THEMES.includes(o.theme as Theme) ? (o.theme as Theme) : DEFAULTS.theme,
      editorImages: typeof o.editorImages === 'boolean' ? o.editorImages : DEFAULTS.editorImages,
      shrinkImages: typeof o.shrinkImages === 'boolean' ? o.shrinkImages : DEFAULTS.shrinkImages,
      shrinkMaxPx: SHRINK_SIZES.includes(o.shrinkMaxPx as (typeof SHRINK_SIZES)[number]) ? (o.shrinkMaxPx as number) : DEFAULTS.shrinkMaxPx,
    };
  } catch {
    return DEFAULTS;
  }
}

let current = load();
const listeners = new Set<() => void>();

const darkQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

/** 今の設定から明るい・濃いを決めて、<html data-theme> に付ける */
function applyTheme(): void {
  if (typeof document === 'undefined') return;
  const dark = current.theme === 'dark' || (current.theme === 'auto' && (darkQuery?.matches ?? false));
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

// 最初の描画の前に付けておく(画面がちらつかないように)。自動のときは OS の切り替えにも付いていく
applyTheme();
darkQuery?.addEventListener('change', applyTheme);

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* 保存できなくても、このタブの中では効く */
  }
  applyTheme();
  for (const l of listeners) l();
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
