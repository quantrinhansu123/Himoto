import 'server-only';
import type { PoolClient } from 'pg';
import { TelegramContinuation } from './telegram-delivery';

type Database = Pick<PoolClient, 'query'>;

export class TelegramGroupWait extends TelegramContinuation {
  constructor(readonly seconds: number) { super('GROUP_PACING'); }
}

// Negative chat IDs identify groups/channels. Count each album item separately.
// Workers on different instances (including reports) contend for the same row.
async function schedule(db: Database, chat: string, items: number, cooldown: number) {
  if (process.env.HIMOTO_TELEGRAM_PACING === '0' || !/^-\d+$/.test(String(chat))) return 0;
  const result = await db.query('SELECT himoto.reserve_telegram_messages($1,$2,$3) AS delay', [chat, items, cooldown]);
  return Number(result.rows[0].delay);
}

export async function reserveTelegramMessages(db: Database, chat: string, count: number) {
  const seconds = await schedule(db, chat, count, 0);
  if (seconds > 0) throw new TelegramGroupWait(seconds);
}

export async function shareTelegramCooldown(db: Database, chat: string, seconds: number) {
  // A failure to share a 429 must never prevent the original worker from
  // persisting its own retry time and the already acknowledged message IDs.
  await schedule(db, chat, 0, seconds).catch(() => console.error('Telegram group cooldown unavailable'));
}
