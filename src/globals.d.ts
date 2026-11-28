/** Injected by Vite from package.json (see vite.config.ts). */
declare const __APP_VERSION__: string

interface ImportMetaEnv {
  /** Supabase project URL. Uploads are disabled when unset (see src/data/sync.ts). */
  readonly VITE_SUPABASE_URL?: string
  /** Supabase anon (publishable) key. Public by design: the table only accepts inserts. */
  readonly VITE_SUPABASE_ANON_KEY?: string
}
