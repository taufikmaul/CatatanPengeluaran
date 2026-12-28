import { DurableObject } from "cloudflare:workers";

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    chat?: { id?: number; type?: string };
    message_thread_id?: number;
    photo?: Array<{ file_id?: string }>;
    document?: { file_id?: string; mime_type?: string; file_name?: string };
    voice?: { file_id?: string };
    text?: string;
    caption?: string;
  };
  callback_query?: {
    id?: string;
    message?: {
      message_id?: number;
      chat?: { id?: number; type?: string };
    };
  };
  [key: string]: unknown;
}

export interface QueuedWebhookMessage {
  update: TelegramUpdate;
  dedupKey: string;
  shardKey: string;
  receivedAt: string;
  kind: "callback_query" | "photo" | "voice" | "document" | "text" | "other";
}

export interface DedupResult {
  duplicate: boolean;
  key: string;
}

const DEFAULT_TTL_SECONDS = 604800; // 7 hari
const MAX_PRUNE_BATCH = 500;
const ORIGIN_TIMEOUT_MS = 25000;

function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.byteLength !== bBytes.byteLength) {
    return false;
  }
  return crypto.subtle.timingSafeEqual(aBytes, bBytes);
}

function classifyUpdate(update: TelegramUpdate): {
  kind: QueuedWebhookMessage["kind"];
  shardKey: string;
  dedupKeys: string[];
} {
  if (update.callback_query) {
    const cb = update.callback_query;
    const chatId = cb.message?.chat?.id;
    const shardKey = chatId !== undefined ? `chat:${chatId}` : "callback:global";
    const keys: string[] = [];
    if (cb.id) {
      keys.push(`cb:${cb.id}`);
    }
    if (typeof update.update_id === "number") {
      keys.push(`upd:${update.update_id}`);
    }
    return {
      kind: "callback_query",
      shardKey,
      dedupKeys: keys.length > 0 ? keys : [`rand:${crypto.randomUUID()}`],
    };
  }

  const msg = update.message;
  const chatId = msg?.chat?.id;
  const msgId = msg?.message_id;
  const shardKey = chatId !== undefined ? `chat:${chatId}` : "msg:global";
  const keys: string[] = [];

  if (chatId !== undefined && msgId !== undefined) {
    keys.push(`msg:${chatId}:${msgId}`);
  }
  if (typeof update.update_id === "number") {
    keys.push(`upd:${update.update_id}`);
  }

  let kind: QueuedWebhookMessage["kind"] = "other";
  if (msg?.photo && msg.photo.length > 0) {
    kind = "photo";
  } else if (msg?.voice) {
    kind = "voice";
  } else if (msg?.document) {
    kind = "document";
  } else if (msg?.text) {
    kind = "text";
  }

  return {
    kind,
    shardKey,
    dedupKeys: keys.length > 0 ? keys : [`rand:${crypto.randomUUID()}`],
  };
}

function computeRetryDelaySeconds(attempts: number): number {
  const safeAttempt = Math.max(1, attempts);
  // 5s, 15s, 45s, 120s, 300s (dibatasi maks 300s)
  return Math.min(300, Math.round(5 * Math.pow(3, safeAttempt - 1)));
}

export class WebhookDeduplicator extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS seen_events (
          event_key TEXT PRIMARY KEY,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_seen_events_expires_at
          ON seen_events(expires_at);
      `);
    });
  }

  async checkAndMark(keys: string[], ttlSeconds = DEFAULT_TTL_SECONDS): Promise<DedupResult> {
    const uniqueKeys = [...new Set(keys.filter(Boolean))];
    if (uniqueKeys.length === 0) {
      return { duplicate: false, key: "" };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = nowSec + Math.max(60, ttlSeconds);

    // Bersihkan sebagian entri kedaluwarsa secara hemat
    this.ctx.storage.sql.exec(
      `DELETE FROM seen_events
       WHERE event_key IN (
         SELECT event_key FROM seen_events
         WHERE expires_at <= ?
         LIMIT ?
       )`,
      nowSec,
      MAX_PRUNE_BATCH,
    );

    // Cek seluruh key terlebih dahulu (synchronous SQLite di dalam DO = atomic per instance)
    for (const key of uniqueKeys) {
      const existing = this.ctx.storage.sql
        .exec<{ event_key: string }>(
          "SELECT event_key FROM seen_events WHERE event_key = ? AND expires_at > ? LIMIT 1",
          key,
          nowSec,
        )
        .toArray();
      if (existing.length > 0) {
        return { duplicate: true, key };
      }
    }

    for (const key of uniqueKeys) {
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO seen_events (event_key, expires_at, created_at)
         VALUES (?, ?, ?)`,
        key,
        expiresAt,
        nowSec,
      );
    }

    return { duplicate: false, key: uniqueKeys[0] };
  }

  async releaseKeys(keys: string[]): Promise<void> {
    for (const key of keys) {
      if (!key) continue;
      this.ctx.storage.sql.exec("DELETE FROM seen_events WHERE event_key = ?", key);
    }
  }
}

async function handleWebhookRequest(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    return Response.json({ status: "ok", service: "catpen-telegram-webhook" });
  }
  if (request.method !== "POST") {
    return Response.json({ ok: false, error: "Method Not Allowed" }, { status: 405 });
  }

  const expectedSecret = (env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (expectedSecret) {
    const providedSecret = (request.headers.get("x-telegram-bot-api-secret-token") || "").trim();
    if (!providedSecret || !timingSafeEqualString(providedSecret, expectedSecret)) {
      console.warn(JSON.stringify({ event: "webhook_auth_rejected" }));
      return Response.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    console.warn(JSON.stringify({ event: "webhook_invalid_json" }));
    return Response.json({ ok: true, skipped: "invalid_json" });
  }

  if (!update || typeof update !== "object") {
    return Response.json({ ok: true, skipped: "empty_payload" });
  }

  const { kind, shardKey, dedupKeys } = classifyUpdate(update);
  const ttlSeconds = Number.parseInt(env.DEDUP_TTL_SECONDS || `${DEFAULT_TTL_SECONDS}`, 10) || DEFAULT_TTL_SECONDS;
  const dedupStub = env.WEBHOOK_DEDUP.getByName(shardKey);

  const dedupRes = await dedupStub.checkAndMark(dedupKeys, ttlSeconds);
  if (dedupRes.duplicate) {
    console.log(
      JSON.stringify({
        event: "webhook_duplicate_dropped",
        kind,
        shardKey,
        dedupKey: dedupRes.key,
        updateId: update.update_id ?? null,
      }),
    );
    return Response.json({ ok: true, duplicate: true });
  }

  const queueMsg: QueuedWebhookMessage = {
    update,
    dedupKey: dedupRes.key,
    shardKey,
    receivedAt: new Date().toISOString(),
    kind,
  };

  try {
    await env.WEBHOOK_QUEUE.send(queueMsg);
  } catch (err) {
    // Jika enqueue gagal, lepas key agar retry dari Telegram tidak dianggap duplikat
    await dedupStub.releaseKeys(dedupKeys);
    console.error(
      JSON.stringify({
        event: "webhook_enqueue_failed",
        kind,
        shardKey,
        dedupKey: dedupRes.key,
        updateId: update.update_id ?? null,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return Response.json({ ok: false, error: "Queue unavailable" }, { status: 503 });
  }

  console.log(
    JSON.stringify({
      event: "webhook_enqueued",
      kind,
      shardKey,
      dedupKey: dedupRes.key,
      updateId: update.update_id ?? null,
    }),
  );

  return Response.json({ ok: true, queued: true });
}

async function deliverToOrigin(
  message: Message<QueuedWebhookMessage>,
  env: Env,
): Promise<void> {
  const payload = message.body;
  const originUrl = (env.ORIGIN_INGEST_URL || "").trim();
  if (!originUrl) {
    console.error(
      JSON.stringify({
        event: "origin_url_missing",
        dedupKey: payload.dedupKey,
      }),
    );
    message.retry({ delaySeconds: computeRetryDelaySeconds(message.attempts) });
    return;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ORIGIN_TIMEOUT_MS);

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Catpen-Dedup-Key": payload.dedupKey,
      "X-Catpen-Attempt": String(message.attempts),
    };
    const originSecret = (env.ORIGIN_INGEST_SECRET || env.TELEGRAM_WEBHOOK_SECRET || "").trim();
    if (originSecret) {
      headers["X-Telegram-Bot-Api-Secret-Token"] = originSecret;
    }

    const res = await fetch(originUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload.update),
      signal: controller.signal,
    });

    if (res.ok) {
      console.log(
        JSON.stringify({
          event: "origin_delivered",
          kind: payload.kind,
          dedupKey: payload.dedupKey,
          status: res.status,
          attempts: message.attempts,
        }),
      );
      message.ack();
      return;
    }

    // Permanent client errors (selain 408/429/403) tidak perlu retry tanpa batas
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429 || res.status === 403;
    console.warn(
      JSON.stringify({
        event: "origin_delivery_failed",
        kind: payload.kind,
        dedupKey: payload.dedupKey,
        status: res.status,
        retryable,
        attempts: message.attempts,
      }),
    );

    if (retryable) {
      message.retry({ delaySeconds: computeRetryDelaySeconds(message.attempts) });
    } else {
      message.ack();
    }
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "origin_delivery_exception",
        kind: payload.kind,
        dedupKey: payload.dedupKey,
        attempts: message.attempts,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    message.retry({ delaySeconds: computeRetryDelaySeconds(message.attempts) });
  } finally {
    clearTimeout(timeoutId);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "catpen-telegram-webhook" });
    }
    if (url.pathname === "/webhook") {
      return handleWebhookRequest(request, env);
    }
    return Response.json({ ok: false, error: "Not Found" }, { status: 404 });
  },

  async queue(batch: MessageBatch<QueuedWebhookMessage>, env: Env): Promise<void> {
    if (batch.queue === "catpen-webhook-dlq") {
      for (const message of batch.messages) {
        const body = message.body;
        console.error(
          JSON.stringify({
            event: "webhook_dlq_received",
            dedupKey: body?.dedupKey ?? null,
            kind: body?.kind ?? null,
            updateId: body?.update?.update_id ?? null,
            chatId: body?.update?.message?.chat?.id ?? body?.update?.callback_query?.message?.chat?.id ?? null,
            messageId: body?.update?.message?.message_id ?? null,
            receivedAt: body?.receivedAt ?? null,
            attempts: message.attempts,
          }),
        );
        message.ack();
      }
      return;
    }

    for (const message of batch.messages) {
      await deliverToOrigin(message, env);
    }
  },
} satisfies ExportedHandler<Env, QueuedWebhookMessage>;
