import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import { randomBytes } from 'crypto';
import { normalizeDbVersion, saveVersionedDb } from '@/lib/db-version';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const DB_KEY = 'alef_barber_db';
const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl = process.env.STORAGE_URL || process.env.REDIS_URL || process.env.KV_URL;
let redisClient: Redis | null = null;
function redis() {
  if (!redisClient && redisUrl) redisClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000, lazyConnect: true });
  return redisClient;
}
async function getDb() {
  const r = redis();
  if (r) {
    if (r.status === 'wait') await r.connect();
    const raw = await r.get(DB_KEY);
    if (!raw) throw new Error('Database record not found');
    return normalizeDbVersion(JSON.parse(raw));
  }
  if (!fs.existsSync(dbPath)) throw new Error('Database file not found');
  return normalizeDbVersion(JSON.parse(fs.readFileSync(dbPath, 'utf8')));
}
async function saveDb(db: any) {
  const r = redis();
  if (r) {
    if (r.status === 'wait') await r.connect();
    await saveVersionedDb(r, DB_KEY, db);
    return;
  }
  db._version = Number(db._version || 0) + 1;
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');
}
const persianFormatter = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' });
function gregorianDateForPersian(input: string): string | null {
  const match = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(String(input || ''));
  if (!match) return null;
  const py = Number(match[1]), pm = Number(match[2]), pd = Number(match[3]);
  const start = Date.UTC(py + 621, 2, 1);
  for (let offset = -70; offset < 370; offset++) {
    const d = new Date(start + offset * 86400000);
    const parts = persianFormatter.formatToParts(d);
    const val = (type: string) => Number(parts.find(x => x.type === type)?.value || 0);
    if (val('year') === py && val('month') === pm && val('day') === pd) {
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    }
  }
  return null;
}
async function sendReminder(token: string, chatId: string, booking: any, operator: any, salon: any) {
  const services = Array.isArray(booking.services) ? booking.services.join('، ') : String(booking.services || '-');
  const message = `⏰ یادآوری نوبت سالن پیرایش الف

سلام ${booking.customer_name || 'دوست عزیز'} 🌿
حدود یک ساعت تا نوبتت باقی مانده؛ اگر در مسیر نیستی، بهتره کم‌کم راه بیفتی.

💈 آرایشگر: ${operator?.name || booking.operator_name || '-'}
📅 تاریخ: ${booking.date || '-'}
🕒 ساعت حضور: ${booking.start_time || '-'}
✂️ خدمات: ${services}
📍 ${salon?.address || 'آدرس سالن را از اطلاعات تماس سایت ببین.'}
🔖 کد پیگیری: ${booking.ref_id || booking.id}

لطفاً حداقل ۱۵ دقیقه زودتر در سالن حاضر شو. اگر تأخیر داری، همین حالا با آرایشگرت هماهنگ کن. در صورت گذشتن زمان رزرو، حفظ نوبت تضمین نمی‌شود.`;
  const response = await fetch(`https://tapi.bale.ai/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: message, reply_markup: { inline_keyboard: [[{ text: '📋 مشاهده و پیگیری نوبت‌ها', callback_data: 'customer:bookings' }]] } }),
    signal: AbortSignal.timeout(12000)
  });
  const result = await response.json().catch(() => ({}));
  return Boolean(response.ok && result?.ok);
}
export async function GET(request: Request) {
  const secret = String(process.env.CRON_SECRET || '').trim();
  const auth = request.headers.get('authorization') || '';
  if (!secret || auth !== `Bearer ${secret}`) return NextResponse.json({ ok: false }, { status: 401 });
  const db = await getDb();
  const token = String(process.env.BALE_BOT_TOKEN || db?.salon_info?.bale_bot_token || '').trim();
  if (!token) return NextResponse.json({ ok: false, error: 'Bale token is not configured' }, { status: 503 });
  const now = Date.now();
  const lockClient = redis();
  const lockKey = 'alef_appointment_reminder_cron_lock';
  const lockValue = randomBytes(16).toString('hex');
  if (process.env.VERCEL && !lockClient) {
    return NextResponse.json({ ok: false, error: 'Persistent Redis storage is required for scheduled reminders.' }, { status: 503 });
  }
  if (lockClient) {
    if (lockClient.status === 'wait') await lockClient.connect();
    const lock = await lockClient.set(lockKey, lockValue, 'EX', 240, 'NX');
    if (lock !== 'OK') return NextResponse.json({ ok: true, skipped: 'another reminder run is active' });
  }

  let sent = 0, skipped = 0, failed = 0;
  try {
    const dateCache = new Map<string, string | null>();
    for (const booking of (db.bookings || [])) {
      if (String(booking.payment_status || '').toUpperCase() !== 'PAID' || !booking.customer_chat_id || booking.reminder_1h_sent_at || booking.is_test || ['CANCELLED', 'CANCELED'].includes(String(booking.status || '').toUpperCase())) { skipped++; continue; }
      let gregorian = dateCache.get(String(booking.date));
      if (gregorian === undefined) { gregorian = gregorianDateForPersian(String(booking.date)); dateCache.set(String(booking.date), gregorian); }
      if (!gregorian || !/^\\d{2}:\\d{2}$/.test(String(booking.start_time || ''))) { skipped++; continue; }
      const due = Date.parse(`${gregorian}T${booking.start_time}:00+03:30`) - 60 * 60 * 1000;
      if (!Number.isFinite(due) || due > now || due < now - 7 * 60 * 1000) { skipped++; continue; }
      const operator = (db.operators || []).find((x: any) => Number(x.id) === Number(booking.operator_id));
      try {
        const ok = await sendReminder(token, String(booking.customer_chat_id), booking, operator, db.salon_info || {});
        if (ok) { booking.reminder_1h_sent_at = new Date().toISOString(); sent++; }
        else { booking.reminder_last_error_at = new Date().toISOString(); failed++; }
      } catch (error) {
        booking.reminder_last_error_at = new Date().toISOString(); failed++;
        console.error('Appointment reminder failed:', error);
      }
    }
    if (sent || failed) await saveDb(db);
    return NextResponse.json({ ok: true, sent, skipped, failed });
  } finally {
    if (lockClient) {
      try {
        await lockClient.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, lockKey, lockValue);
      } catch (error) { console.error('Reminder cron lock release failed:', error); }
    }
  }
}
