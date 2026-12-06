interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  /** 計測画面のフォルダ ID の初期値(任意) */
  readonly VITE_TEST_VAULT_FOLDER_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
