// Wrangler secrets tidak tertulis di wrangler.jsonc agar tidak bocor ke git.
// File ini melengkapi tipe hasil `wrangler types` (`worker-configuration.d.ts`).
interface Env {
  TELEGRAM_WEBHOOK_SECRET?: string;
  ORIGIN_INGEST_SECRET?: string;
}
