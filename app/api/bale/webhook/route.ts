import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import { randomBytes } from 'crypto';
import { createTcartInvoice, getTcartInvoice } from '@/lib/tcart';
import { hashPassword, verifyPassword } from '@/lib/password';
import { normalizeDbVersion, saveVersionedDb } from '@/lib/db-version';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const preferredRegion = 'fra1';

const DB_KEY = 'alef_barber_db';
const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl = process.env.STORAGE_URL || process.env.REDIS_URL || process.env.KV_URL;
let redisClient: Redis | null = null;
const localSessions = new Map<string, any>();
const localWebhookLocks = new Set<string>();
const localWebhookDone = new Set<string>();
let localReservationBusy = false;
type Obj = Record<string, any>;
type Role = 'owner' | 'admin' | 'barber' | 'customer';

function redis(): Redis | null {
  if (!redisClient && redisUrl) redisClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000, lazyConnect: true });
  return redisClient;
}
async function getDb(): Promise<Obj> {
  const r = redis();
  if (r) {
    try { if (r.status === 'wait') await r.connect(); const raw = await r.get(DB_KEY); if (raw) return normalizeDbVersion(JSON.parse(raw)); }
    catch (e) { console.error('Bale DB read failed', e); throw new Error('اتصال به پایگاه داده برقرار نشد؛ عملیات متوقف شد تا اطلاعات اشتباه ذخیره نشود.'); }
  }
  if (!r && process.env.NODE_ENV === 'production') throw new Error('Redis is required for production data storage.');
  if (fs.existsSync(dbPath)) return normalizeDbVersion(JSON.parse(fs.readFileSync(dbPath, 'utf8')));
  return normalizeDbVersion({ bookings: [], operators: [], services: [], portfolios: [], intervals: [], off_days: [], discounts: [], salon_info: {} });
}
async function saveDb(db: Obj) {
  const r = redis();
  if (r) {
    try { if (r.status === 'wait') await r.connect(); await saveVersionedDb(r, DB_KEY, db); return; }
    catch (e) { console.error('Bale DB write failed', e); throw new Error(e instanceof Error ? e.message : 'ذخیره در پایگاه داده انجام نشد.'); }
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Redis is required for production data storage.');
  db._version = Number(db._version || 0) + 1;
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');
}

async function acquireReservationLock(): Promise<null | (() => Promise<void>)> {
  const r = redis();
  const key = 'alef_bale_reservation_lock';
  const nonce = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  if (r) {
    if (r.status === 'wait') await r.connect();
    const result = await r.set(key, nonce, 'PX', 60000, 'NX');
    if (result !== 'OK') return null;
    return async () => { try { await r.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, key, nonce); } catch (e) { console.error('Reservation lock release failed', e); } };
  }
  if (localReservationBusy) return null;
  localReservationBusy = true;
  return async () => { localReservationBusy = false; };
}

async function getSession(id: string) {
  const r = redis();
  if (r) { try { if (r.status === 'wait') await r.connect(); return JSON.parse((await r.get(`alef_bale_session:${id}`)) || '{}'); } catch { throw new Error('ذخیره نشست انجام نشد؛ لطفاً دوباره تلاش کنید.'); } }
  return localSessions.get(id) || {};
}
async function setSession(id: string, value: Obj) {
  const r = redis();
  if (r) { if (r.status === 'wait') await r.connect(); await r.set(`alef_bale_session:${id}`, JSON.stringify(value), 'EX', 60 * 60 * 3); }
  else localSessions.set(id, value);
}
async function clearSession(id: string) {
  const r = redis(); if (r) await r.del(`alef_bale_session:${id}`); else localSessions.delete(id);
}
async function claimWebhookUpdate(updateId: string) {
  const r = redis();
  const suffix = updateId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  const doneKey = 'alef_bale_update_done:' + suffix;
  const lockKey = 'alef_bale_update_lock:' + suffix;
  const nonce = randomBytes(16).toString('hex');
  if (r) {
    if (r.status === 'wait') await r.connect();
    if (await r.exists(doneKey)) return { status: 'done' as const };
    if (await r.set(lockKey, nonce, 'PX', 120000, 'NX') !== 'OK') return { status: 'busy' as const };
    const release = async () => {
      try { await r.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, lockKey, nonce); }
      catch (error) { console.error('Bale update lock release failed:', error); }
    };
    return { status: 'claimed' as const, release, complete: async () => { await r.set(doneKey, '1', 'EX', 86400); await release(); } };
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Redis is required for reliable Bale webhook deduplication.');
  if (localWebhookDone.has(suffix)) return { status: 'done' as const };
  if (localWebhookLocks.has(suffix)) return { status: 'busy' as const };
  localWebhookLocks.add(suffix);
  const release = async () => { localWebhookLocks.delete(suffix); };
  return { status: 'claimed' as const, release, complete: async () => { localWebhookDone.add(suffix); if (localWebhookDone.size > 2000) localWebhookDone.clear(); await release(); } };
}
function tokenFor(db: Obj) { return String(process.env.BALE_BOT_TOKEN || db?.salon_info?.bale_bot_token || '').trim(); }
async function bale(token: string, method: string, payload: any) {
  const res = await fetch(`https://tapi.bale.ai/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) throw new Error(data?.description || `خطای بله (${res.status})`);
  return data;
}
async function send(token: string, chat: string | number, text: string, keyboard?: any) {
  return bale(token, 'sendMessage', { chat_id: chat, text, ...(keyboard ? { reply_markup: keyboard } : {}) });
}
async function sendPhotoData(token: string, chat: string | number, dataUri: string, caption = '') {
  const match = dataUri.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return false;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > 5 * 1024 * 1024) return false;
  const form = new FormData(); form.set('chat_id', String(chat)); form.set('caption', caption);
  form.set('photo', new Blob([bytes], { type: match[1] }), `portfolio.${match[1].split('/')[1]}`);
  const res = await fetch(`https://tapi.bale.ai/bot${token}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
  const result = await res.json().catch(() => ({})); return Boolean(res.ok && result?.ok);
}

function customerConfirmationText(booking: Obj, db: Obj) {
  const salon = db.salon_info || {};
  const operator = (db.operators || []).find((item: Obj) => Number(item.id) === Number(booking.operator_id));
  const services = Array.isArray(booking.services) ? booking.services.join('، ') : String(booking.services || '-');
  const address = String(salon.address || '').trim();
  const mapUrl = String(salon.map_url || '').trim();
  return `سلام ${booking.customer_name || 'دوست عزیز'} 🌿
این ربات رسمی سالن پیرایش الف است.

🎉 پرداخت شما با موفقیت تأیید شد؛ نوبتتان قطعی است!

🌿 از انتخاب سالن ${salon.name || 'الف'} سپاسگزاریم.

💈 آرایشگر: ${operator?.name || booking.operator_name || '-'}
📅 تاریخ: ${booking.date || '-'}
⏰ ساعت حضور: ${booking.start_time || '-'}
🕒 پایان تقریبی: ${booking.end_time || '-'}
✂️ خدمات: ${services}
⏳ مدت زمان: ${booking.duration ? `${booking.duration} دقیقه` : 'طبق زمان‌بندی خدمات'}
💰 مبلغ پرداخت‌شده: ${toman(booking.amount)}
🔖 کد پیگیری: ${booking.ref_id || booking.id}

📌 نکات مهم پیش از مراجعه:
۱) لطفاً حداقل ۱۵ دقیقه زودتر از ساعت رزرو در سالن حضور داشته باشید.
۲) اگر زمان نوبت بگذرد و مراجعه نکنید، نوبت از دست‌رفته محسوب می‌شود و سالن تعهدی برای نگه‌داشتن آن یا جابه‌جایی نوبت‌های بعدی ندارد.
۳) برای دریافت خدمات پس از ازدست‌رفتن نوبت، با آرایشگر هماهنگ کنید و در اولین زمان خالی بعدی مراجعه کنید.
۴) برای تغییر ساعت یا خدمات، از قبل با سالن هماهنگ کنید.
۵) کد پیگیری را تا پایان مراجعه نگه دارید.

${salon.arrival_rule ? `📍 توضیح سالن: ${String(salon.arrival_rule)}\n` : ''}${salon.cancellation_rule ? `📌 قوانین سالن: ${String(salon.cancellation_rule)}\n` : ''}${address ? `🏠 آدرس سالن: ${address}\n` : ''}${mapUrl ? `🗺 مسیر سالن: ${mapUrl}\n` : ''}
منتظر دیدارتان هستیم ❤️`;
}
async function sendPendingCustomerConfirmation(token: string, chat: string, sender: string, db: Obj) {
  const booking = (db.bookings || []).find((item: Obj) =>
    String(item.customer_chat_id || '') === sender &&
    paid(item) &&
    !item.customer_bale_notified_at
  );
  if (!booking) return false;
  await send(token, chat, customerConfirmationText(booking, db), keyboard('customer'));
  booking.customer_bale_notified_at = new Date().toISOString();
  await saveDb(db);
  return true;
}

function normalizeIranPhone(value: any): string {
  let phone = String(value || '').replace(/[۰-۹]/g, (d: string) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d: string) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[^\d+]/g, '').replace(/^\+/, '');
  if (phone.startsWith('0098')) phone = '0' + phone.slice(4);
  else if (phone.startsWith('98')) phone = '0' + phone.slice(2);
  else if (phone.startsWith('9') && phone.length === 10) phone = '0' + phone;
  return /^09\d{9}$/.test(phone) ? phone : phone.replace(/\D/g, '');
}
function toman(n: any) { return `${Number(n || 0).toLocaleString('fa-IR')} تومان`; }
function toMins(v: string) { const [h, m] = String(v || '0:0').split(':').map(Number); return h * 60 + m; }
function toTime(v: number) { return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; }
function shamsiDays() {
  const out: any[] = []; const now = new Date();
  for (let i = 0; i < 10; i++) { const d = new Date(now); d.setDate(now.getDate() + i); const p = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d); const g = (t: string) => p.find(x => x.type === t)?.value || ''; out.push({ date: `${g('year')}/${g('month')}/${g('day')}`, label: `${i === 0 ? 'امروز' : i === 1 ? 'فردا' : new Intl.DateTimeFormat('fa-IR-u-ca-persian', { weekday: 'long' }).format(d)} ${g('day')}` }); }
  return out;
}
function barberList(db: Obj) { return (db.operators || []).filter((x: Obj) => ['barber', 'operator'].includes(String(x.role || '').toLowerCase()) && String(x.username || '').toLowerCase() !== 'admin' && Number(x.id) !== 99); }
function adminPermissions(db: Obj, senderId: string): string[] {
  const item = (db.bale_admins || []).find((x: Obj) => String(x.chat_id || '') === senderId && x.active !== false);
  return Array.isArray(item?.permissions) ? item.permissions.map((x: any) => String(x)) : [];
}
function actorFor(db: Obj, senderId: string): { role: Role; operator?: Obj } {
  if (String(process.env.BALE_OWNER_CHAT_ID || '').trim() === senderId && senderId) return { role: 'owner' };
  const admin = (db.bale_admins || []).find((x: Obj) => String(x.chat_id || '') === senderId && x.active !== false);
  if (admin) return { role: 'admin', operator: admin };
  const op = (db.operators || []).find((x: Obj) => String(x.bale_chat_id || '').trim() === senderId);
  if (!op) return { role: 'customer' };
  if (['developer', 'owner'].includes(String(op.role).toLowerCase())) return { role: 'owner', operator: op };
  if (['barber', 'operator'].includes(String(op.role).toLowerCase())) return { role: 'barber', operator: op };
  return { role: 'customer' };
}
function keyboard(role: Role) {
  if (role === 'owner') return { inline_keyboard: [
    [{ text: '📊 داشبورد سالن', callback_data: 'owner:stats' }, { text: '💰 درآمد و تسویه', callback_data: 'owner:revenue' }],
    [{ text: '📅 نوبت‌های امروز', callback_data: 'owner:today' }, { text: '⏳ در انتظار پرداخت', callback_data: 'owner:pending' }],
    [{ text: '🗓 همه نوبت‌ها', callback_data: 'owner:bookings' }, { text: '💳 گزارش پرداخت‌ها', callback_data: 'owner:payments' }],
    [{ text: '👥 مدیریت تیم', callback_data: 'owner:staff' }, { text: '✂️ خدمات و تعرفه‌ها', callback_data: 'owner:services' }],
    [{ text: '🛡️ مدیران اجرایی', callback_data: 'owner:admins' }, { text: '🧩 مدیریت در بله', callback_data: 'mg:home' }],
    [{ text: '🕒 شیفت و تعطیلات', callback_data: 'owner:shifts' }, { text: '🎟 کدهای تخفیف', callback_data: 'owner:discounts' }],
    [{ text: '🖼 گالری نمونه‌کار', callback_data: 'owner:portfolio' }, { text: '🏢 تنظیمات سالن', callback_data: 'owner:info' }],
    [{ text: '🧩 پنل مدیریت پیشرفته', callback_data: 'mg:home' }, { text: '⚙️ سلامت سیستم', callback_data: 'owner:system' }],
    [{ text: '❔ راهنما', callback_data: 'help' }]
  ] };
  if (role === 'admin') return { inline_keyboard: [
    [{ text: '📅 برنامه امروز سالن', callback_data: 'admin:today' }, { text: '🗓 نوبت‌های اخیر', callback_data: 'admin:bookings' }],
    [{ text: '⏳ در انتظار پرداخت', callback_data: 'admin:pending' }, { text: '👥 فهرست تیم', callback_data: 'admin:staff' }],
    [{ text: '✂️ خدمات و تعرفه‌ها', callback_data: 'admin:services' }, { text: '🕒 شیفت و تعطیلات', callback_data: 'admin:shifts' }],
    [{ text: '🖼 نمونه‌کارها', callback_data: 'admin:portfolio' }, { text: '🔗 شناسه حساب', callback_data: 'mg:myid' }],
    [{ text: '❔ راهنما', callback_data: 'help' }]
  ] };
  if (role === 'barber') return { inline_keyboard: [
    [{ text: '📅 برنامه امروز من', callback_data: 'barber:today' }, { text: '🗓 نوبت‌های من', callback_data: 'barber:bookings' }],
    [{ text: '📊 درآمد و عملکرد', callback_data: 'barber:stats' }, { text: '✂️ خدمات من', callback_data: 'barber:services' }],
    [{ text: '🕒 شیفت و تعطیلات', callback_data: 'barber:shifts' }, { text: '🖼 نمونه‌کارها', callback_data: 'barber:portfolio' }],
    [{ text: '🎟 تخفیف‌های من', callback_data: 'barber:discounts' }, { text: '👤 پروفایل من', callback_data: 'barber:profile' }],
    [{ text: '🎨 ظاهر صفحه من', callback_data: 'barber:theme' }, { text: '🧩 مدیریت در بله', callback_data: 'mg:home' }],
    [{ text: '🔗 اتصال حساب', callback_data: 'mg:myid' }],
    [{ text: '❔ راهنما', callback_data: 'help' }]
  ] };
  return { inline_keyboard: [
    [{ text: '✂️ رزرو نوبت جدید', callback_data: 'book:start' }, { text: '📋 نوبت‌های من', callback_data: 'customer:bookings' }],
    [{ text: '💈 انتخاب آرایشگر', callback_data: 'public:barbers' }, { text: '💎 خدمات و قیمت‌ها', callback_data: 'public:services' }],
    [{ text: '🔎 پیگیری رزرو', callback_data: 'customer:track' }, { text: '☎️ تماس با سالن', callback_data: 'public:contact' }],
    [{ text: '🔔 اتصال شماره و دریافت رسید', callback_data: 'customer:link' }],
    [{ text: '❔ راهنمای رزرو', callback_data: 'help' }]
  ] };
}
function menuText(role: Role, op?: Obj) {
  const line = '━━━━━━━━━━━━━━━━━━';
  if (role === 'owner') return `👑  مدیر کل / برنامه‌نویس الف\n${line}\nمرکز فرماندهی و توسعه سالن\n\n⚡ دسترسی سریع به عملیات روزانه، درآمد، نوبت‌ها و تیم\n\n🛡️ نشست مدیریتی شما فعال است.\nاز داشبورد زیر یک بخش را انتخاب کن.`;
  if (role === 'admin') return `🛡️  پنل اجرایی الف\n${line}\nدسترسی مدیریتی محدود و ثبت‌شده\n\n📅 پیگیری برنامه و نوبت‌ها\n✂️ مشاهده خدمات و تیم\n🕒 مشاهده شیفت‌ها و نمونه‌کارها\n\nدسترسی مالی و تنظیمات اصلی فقط در اختیار مدیر کل / برنامه‌نویس است.`;
  if (role === 'barber') return `💈  سالن پیرایش الف\n${line}\nپنل اختصاصی ${op?.name || 'همکار'}\n\n📅 برنامه و نوبت‌ها\n📊 عملکرد و درآمد\n🖼 نمونه‌کار و پروفایل\n\nاطلاعات این بخش فقط مربوط به حساب خودت است.`;
  return `✦  A L E F   B A R B E R  ✦\n${line}\nبه تجربه رزرو آنلاین الف خوش آمدی 🌟\n\n✂️ انتخاب خدمت و آرایشگر\n📅 مشاهده ساعت‌های آزاد و رزرو\n🔔 دریافت رسید و یادآوری در بله\n\nبرای شروع، یکی از گزینه‌های زیر را انتخاب کن.`;
}
function slotList(db: Obj, opId: number, date: string, duration: number) {
  if ((db.off_days || []).some((x: Obj) => Number(x.operator_id) === opId && x.date === date)) return [];
  const op = (db.operators || []).find((x: Obj) => Number(x.id) === opId);
  const today = shamsiDays()[0]?.date === date;
  const now = new Date(); const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const nowMins = Number(parts.find(x => x.type === 'hour')?.value || 0) * 60 + Number(parts.find(x => x.type === 'minute')?.value || 0);
  const advance = Number(op?.min_advance_hours || 0) * 60;
  const intervals = (db.intervals || []).filter((x: Obj) => Number(x.operator_id) === opId && x.date === date);
  const bookings = (db.bookings || []).filter((x: Obj) => { const created = new Date(x.created_at || 0).getTime(); const expiredPending = String(x.payment_status || '').toUpperCase() !== 'PAID' && created > 0 && Date.now() - created > 10 * 60 * 1000; return Number(x.operator_id) === opId && x.date === date && !expiredPending && !['CANCELLED', 'CANCELED'].includes(String(x.status || '').toUpperCase()); });
  const slots = new Set<string>();
  for (const it of intervals) for (let t = toMins(it.start_time); t + duration <= toMins(it.end_time); t += 30) {
    if (today && t <= nowMins + advance) continue;
    const end = t + duration;
    const conflict = bookings.some((b: Obj) => t < toMins(b.end_time || toTime(toMins(b.start_time) + Number(b.duration || 30))) && toMins(b.start_time) < end);
    if (!conflict) slots.add(toTime(t));
  }
  return [...slots].sort();
}
async function showBarberMenu(token: string, chat: string, db: Obj) {
  const people = barberList(db);
  if (!people.length) return send(token, chat, 'فعلاً آرایشگر فعالی ثبت نشده است.');
  return send(token, chat, '💈 آرایشگر موردنظرت را انتخاب کن:', { inline_keyboard: people.map((x: Obj) => [{ text: x.name, callback_data: `book:barber:${x.id}` }]).concat([[{ text: 'لغو', callback_data: 'book:cancel' }]]) });
}
async function showPortfolio(token: string, chat: string, db: Obj, opId: number) {
  const works = (db.portfolios || []).filter((x: Obj) => Number(x.operator_id) === opId);
  if (!works.length) return send(token, chat, 'برای این آرایشگر هنوز نمونه‌کاری ثبت نشده است.');
  for (const work of works.slice(0, 5)) {
    const ok = work.image ? await sendPhotoData(token, chat, String(work.image), `📸 ${work.title || 'نمونه‌کار'}`) : false;
    if (!ok) await send(token, chat, `📸 ${work.title || 'نمونه‌کار'}\nتصویر در سایت قابل مشاهده است.`);
  }
}
async function bookingCallback(token: string, chat: string, sender: string, db: Obj, data: string) {
  const s = await getSession(chat); const p = data.split(':');
  if (data === 'book:cancel') { await clearSession(chat); return send(token, chat, 'فرآیند رزرو لغو شد.', keyboard('customer')); }
  if (data === 'book:nodiscount') { if (s.step !== 'discount') return send(token, chat, 'ابتدا خدمات را انتخاب کن.'); s.discount_code = null; s.amount = s.subtotal; s.step = 'date'; await setSession(chat, s); return send(token, chat, 'تاریخ موردنظر را انتخاب کن:', { inline_keyboard: shamsiDays().map(x => [{ text: x.label, callback_data: `book:date:${x.date}` }]) }); }
  if (data === 'book:start') return showBarberMenu(token, chat, db);
  if (p[1] === 'barber') {
    const id = Number(p[2]); const op = barberList(db).find((x: Obj) => Number(x.id) === id);
    if (!op) return send(token, chat, 'این آرایشگر در دسترس نیست.');
    const services = (db.services || []).filter((x: Obj) => Number(x.operator_id) === id);
    if (!services.length) return send(token, chat, 'برای این آرایشگر هنوز خدمتی ثبت نشده است.');
    await setSession(chat, { step: 'services', operator_id: id, service_ids: [], customer_chat_id: sender });
    const rows = services.map((x: Obj) => [{ text: `${x.title} | ${toman(x.price)} | ${x.duration || 30} دقیقه`, callback_data: `book:svc:${x.id}` }]);
    rows.push([{ text: '📸 دیدن نمونه‌کارها', callback_data: `book:works:${id}` }], [{ text: 'تأیید خدمات انتخابی', callback_data: 'book:services_done' }], [{ text: 'بازگشت', callback_data: 'book:start' }]);
    await send(token, chat, `💈 ${op.name}\nخدمات موردنظرت را انتخاب کن؛ امکان انتخاب چند خدمت وجود دارد.`, { inline_keyboard: rows });
    return showPortfolio(token, chat, db, id);
  }
  if (p[1] === 'works') return showPortfolio(token, chat, db, Number(p[2]));
  if (p[1] === 'svc') {
    if (s.step !== 'services') return send(token, chat, 'ابتدا آرایشگر را انتخاب کن.');
    const id = p.slice(2).join(':'); const svc = (db.services || []).find((x: Obj) => String(x.id) === id && Number(x.operator_id) === Number(s.operator_id));
    if (!svc) return send(token, chat, 'این خدمت پیدا نشد.');
    const ids = s.service_ids || []; s.service_ids = ids.includes(id) ? ids.filter((x: string) => x !== id) : [...ids, id]; await setSession(chat, s);
    const selected = (db.services || []).filter((x: Obj) => s.service_ids.includes(String(x.id)) && Number(x.operator_id) === Number(s.operator_id));
    const rows = (db.services || []).filter((x: Obj) => Number(x.operator_id) === Number(s.operator_id)).map((x: Obj) => [{ text: `${s.service_ids.includes(String(x.id)) ? '☑️' : '▫️'} ${x.title} | ${toman(x.price)}`, callback_data: `book:svc:${x.id}` }]);
    rows.push([{ text: 'تأیید خدمات', callback_data: 'book:services_done' }], [{ text: 'لغو', callback_data: 'book:cancel' }]);
    return send(token, chat, `انتخاب: ${selected.map((x: Obj) => x.title).join('، ') || 'هیچ‌کدام'}\nزمان: ${selected.reduce((a: number, x: Obj) => a + Number(x.duration || 30), 0)} دقیقه\nمبلغ: ${toman(selected.reduce((a: number, x: Obj) => a + Number(x.price || 0), 0))}`, { inline_keyboard: rows });
  }
  if (data === 'book:services_done') {
    const selected = (db.services || []).filter((x: Obj) => (s.service_ids || []).includes(String(x.id)) && Number(x.operator_id) === Number(s.operator_id));
    if (!selected.length) return send(token, chat, 'حداقل یک خدمت انتخاب کن.');
    s.duration = selected.reduce((a: number, x: Obj) => a + Number(x.duration || 30), 0); s.subtotal = selected.reduce((a: number, x: Obj) => a + Number(x.price || 0), 0); s.services = selected.map((x: Obj) => x.title); s.step = 'discount'; await setSession(chat, s);
    return send(token, chat, `خدمات: ${s.services.join('، ')}\nزمان کل: ${s.duration} دقیقه\nمبلغ پایه: ${toman(s.subtotal)}\n\nاگر کد تخفیف داری، آن را ارسال کن؛ در غیر این صورت «بدون تخفیف» را بفرست.`, { inline_keyboard: [[{ text: 'بدون تخفیف', callback_data: 'book:nodiscount' }], [{ text: 'لغو رزرو', callback_data: 'book:cancel' }]] });
  }
  if (p[1] === 'date') {
    if (s.step !== 'date') return send(token, chat, 'ابتدا خدمات را انتخاب کن.');
    const date = p.slice(2).join(':'); if (!shamsiDays().some(x => x.date === date)) return send(token, chat, 'تاریخ معتبر نیست.');
    const slots = slotList(db, Number(s.operator_id), date, Number(s.duration));
    if (!slots.length) return send(token, chat, 'برای این روز ساعت آزادی وجود ندارد؛ تاریخ دیگری انتخاب کن.', { inline_keyboard: shamsiDays().map(x => [{ text: x.label, callback_data: `book:date:${x.date}` }]) });
    s.date = date; s.step = 'time'; await setSession(chat, s);
    const rows: any[] = []; for (let i = 0; i < slots.length; i += 3) rows.push(slots.slice(i, i + 3).map(t => ({ text: t, callback_data: `book:time:${t}` })));
    return send(token, chat, `📆 ${date}\n⏰ ساعت آزاد را انتخاب کن:`, { inline_keyboard: rows });
  }
  if (p[1] === 'time') {
    if (s.step !== 'time') return send(token, chat, 'ابتدا تاریخ را انتخاب کن.');
    const time = p.slice(2).join(':'); if (!slotList(db, Number(s.operator_id), s.date, Number(s.duration)).includes(time)) return send(token, chat, 'این ساعت دیگر آزاد نیست؛ تاریخ یا ساعت دیگری انتخاب کن.');
    s.start_time = time; s.step = 'contact_or_name'; await setSession(chat, s); return send(token, chat, 'برای ثبت سریع‌تر اطلاعات، دکمه اشتراک‌گذاری شماره و نام را بزن؛ یا اگر ترجیح می‌دهی اطلاعات را دستی وارد کن.', { keyboard: [[{ text: '📲 اشتراک‌گذاری شماره و نام', request_contact: true }], [{ text: '✍️ ورود دستی اطلاعات' }]], resize_keyboard: true, one_time_keyboard: true });
  }
  return send(token, chat, 'مرحله رزرو شناخته نشد. /book را دوباره بزن.');
}
function jalaliTodayKey() {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Tehran' }).formatToParts(new Date());
  const get = (key: string) => parts.find((part) => part.type === key)?.value || '';
  const year = get('year'), month = get('month'), day = get('day');
  return year && month && day ? `${year}/${month}/${day}` : '';
}
function jalaliMonthKey() {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const year = parts.find((part) => part.type === 'year')?.value || '';
  const month = parts.find((part) => part.type === 'month')?.value || '';
  return year && month ? `${year}/${month}` : '';
}
function paid(b: Obj) { return String(b.payment_status || '').toUpperCase() === 'PAID'; }
function bookingText(b: Obj, db: Obj) { const op = (db.operators || []).find((x: Obj) => Number(x.id) === Number(b.operator_id)); return `👤 ${b.customer_name || 'مشتری'}\n📞 ${b.customer_phone || '-'}\n💈 ${op?.name || b.operator_name || '-'}\n📆 ${b.date || '-'} | ⏰ ${b.start_time || '-'} تا ${b.end_time || '-'}\n✂️ ${(b.services || []).join('، ') || '-'}\n💰 ${toman(b.amount)}\n${paid(b) ? '✅ پرداخت‌شده' : '🕓 در انتظار پرداخت'}\n🔖 کد: ${b.ref_id || b.id}`; }

function manageKeyboard(role:Role) {
 return {inline_keyboard:[
  [{text:'➕ افزودن خدمت',callback_data:'mg:addservice'},{text:'✏️ ویرایش خدمت',callback_data:'mg:editservice'}],
  [{text:'🗑 حذف خدمت',callback_data:'mg:delservice'},{text:'🕒 ثبت شیفت',callback_data:'mg:addshift'}],
  [{text:'📅 روز تعطیل',callback_data:'mg:offday'},{text:'🧹 حذف شیفت',callback_data:'mg:delshift'}],
  [{text:'🗓 حذف روز تعطیل',callback_data:'mg:deloffday'}],
  [{text:'🎟 ساخت تخفیف',callback_data:'mg:adddiscount'},{text:'🗑 حذف تخفیف',callback_data:'mg:deldiscount'}],
  [{text:'🖼 افزودن نمونه‌کار',callback_data:'mg:addwork'},{text:'🗑 حذف نمونه‌کار',callback_data:'mg:delwork'}],
  [{text:'👤 ویرایش پروفایل',callback_data:'mg:profile'},{text:'🔐 تغییر رمز',callback_data:'mg:password'}],
  [{text:'⏳ زمان مجاز رزرو',callback_data:'mg:advance'}],
  ...(role==='owner'?[[{text:'➕ افزودن آرایشگر',callback_data:'mg:addstaff'},{text:'👥 فهرست آرایشگران',callback_data:'mg:staff'}],[{text:'🏢 اطلاعات سالن',callback_data:'mg:salon'}],[{text:'📅 مدیریت نوبت‌ها',callback_data:'mg:bookings'}]]:[]),
  [{text:'📋 برنامه کاری من',callback_data:'mg:mine'},{text:'🏠 منوی اصلی',callback_data:'menu'}]
 ]};
}
async function manageAction(token:string,chat:string,sender:string,db:Obj,role:Role,op:Obj|undefined,data:string) {
 const p=data.split(':'); const task=p[1]||''; const own=Number(op?.id);
 if(task==='home')return send(token,chat,'💈 مدیریت مستقل در بله\nتمام کارها را از همین‌جا با دکمه انجام بده؛ نیازی به سایت یا دستور متنی نیست.',manageKeyboard(role));
 if(task==='bookings'&&role==='owner'){const a=(db.bookings||[]).filter((x:Obj)=>!x.is_test).slice().sort((x:Obj,y:Obj)=>String(y.created_at||'').localeCompare(String(x.created_at||''))).slice(0,20);return send(token,chat,a.length?'برای دیدن جزئیات نوبت انتخاب کن:':'نوبتی ثبت نشده.',{inline_keyboard:[...a.map((x:Obj)=>[{text:String(x.customer_name||'مشتری')+' | '+String(x.date||'')+' '+String(x.start_time||'')+' | '+(paid(x)?'پرداخت‌شده':'در انتظار پرداخت'),callback_data:'mg:booking:'+x.id}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='booking'&&role==='owner'){const b=(db.bookings||[]).find((x:Obj)=>String(x.id)===p[2]);if(!b)return send(token,chat,'نوبت پیدا نشد.');return send(token,chat,bookingText(b,db),{inline_keyboard:[[...(paid(b)?[]:[{text:'✅ تأیید پرداخت',callback_data:'mg:bookpaid:'+b.id}]),{text:'❌ لغو نوبت',callback_data:'mg:bookcancel:'+b.id}],[{text:'↩️ فهرست نوبت‌ها',callback_data:'mg:bookings'}]]});}
 if(task==='bookpaid'&&role==='owner'){const b=(db.bookings||[]).find((x:Obj)=>String(x.id)===p[2]);if(!b)return send(token,chat,'نوبت پیدا نشد.');if(paid(b))return send(token,chat,'این نوبت قبلاً پرداخت‌شده است.');const verifiedAt=new Date().toISOString();b.payment_status='PAID';b.status='CONFIRMED';b.paid_at=verifiedAt;b.payment_verification_method='manual_owner';b.payment_verified_by=sender;b.payment_verified_at=verifiedAt;b.payment_audit=Array.isArray(b.payment_audit)?b.payment_audit:[];b.payment_audit.push({action:'manual_payment_confirmed',by:sender,at:verifiedAt,source:'bale_owner'});if(b.discount_applied){const d=(db.discounts||[]).find((x:Obj)=>String(x.code).toUpperCase()===String(b.discount_applied).toUpperCase());if(d)d.usage_count=Number(d.usage_count||0)+1;}await saveDb(db);const barber=(db.operators||[]).find((x:Obj)=>Number(x.id)===Number(b.operator_id));if(barber?.bale_chat_id){try{await send(token,String(barber.bale_chat_id),'🔔 پرداخت نوبت به‌صورت دستی توسط مدیر تأیید شد.\\nمشتری: '+b.customer_name+'\\nتاریخ: '+b.date+' | ساعت: '+b.start_time+'\\nمبلغ: '+toman(b.amount));}catch(error){console.error('Manual payment barber notification failed:',error);}}return send(token,chat,'✅ پرداخت به‌صورت دستی ثبت شد. کد رهگیری بانکی باید با رسید واقعی تطبیق داده شود.',manageKeyboard(role));}
 if(task==='bookcancel'&&role==='owner'){const b=(db.bookings||[]).find((x:Obj)=>String(x.id)===p[2]);if(!b)return send(token,chat,'نوبت پیدا نشد.');return send(token,chat,'از لغو نوبت '+String(b.customer_name||'مشتری')+' در تاریخ '+String(b.date||'')+' مطمئنی؟',{inline_keyboard:[[{text:'بله، لغو شود',callback_data:'mg:bookcancelok:'+b.id},{text:'انصراف',callback_data:'mg:booking:'+b.id}]]});}
 if(task==='bookcancelok'&&role==='owner'){const b=(db.bookings||[]).find((x:Obj)=>String(x.id)===p[2]);if(!b)return send(token,chat,'نوبت پیدا نشد.');if(['CANCELLED','CANCELED'].includes(String(b.status||'').toUpperCase()))return send(token,chat,'این نوبت قبلاً لغو شده است.',manageKeyboard(role));const cancelledAt=new Date().toISOString();b.status='CANCELLED';b.cancelled_at=cancelledAt;b.cancelled_by='owner_bale';b.refund_status=paid(b)?'PENDING_MANUAL_REVIEW':'NOT_APPLICABLE';b.cancellation_audit=Array.isArray(b.cancellation_audit)?b.cancellation_audit:[];b.cancellation_audit.push({action:'booking_cancelled',by:sender,at:cancelledAt,source:'bale_owner'});await saveDb(db);const barber=(db.operators||[]).find((x:Obj)=>Number(x.id)===Number(b.operator_id));if(barber?.bale_chat_id){try{await send(token,String(barber.bale_chat_id),'❌ نوبت مشتری '+String(b.customer_name||'')+' لغو شد.');}catch(error){console.error('Booking cancellation barber notification failed:',error);}}const refundNote=paid(b)?' مبلغ پرداخت‌شده به‌صورت خودکار برگشت داده نشده و نیازمند بررسی و ثبت بازپرداخت جداگانه است.':' نیازی به بازپرداخت ثبت نشده است.';return send(token,chat,'✅ نوبت لغو شد؛ سابقه آن حفظ شد.'+refundNote,manageKeyboard(role));}
 if(task==='staff'&&role==='owner'){const a=barberList(db);return send(token,chat,a.length?'👥 برای مدیریت هر آرایشگر، نامش را انتخاب کن:':'آرایشگری ثبت نشده.',{inline_keyboard:[...a.map((x:Obj)=>[{text:String(x.name),callback_data:'mg:staffitem:'+x.id}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='staffitem'&&role==='owner'){const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(p[2]));if(!x)return send(token,chat,'آرایشگر پیدا نشد.');await setSession(chat,{staff_id:Number(x.id)});return send(token,chat,'مدیریت '+x.name,{inline_keyboard:[[{text:'✏️ ویرایش مشخصات',callback_data:'mg:staffedit'},{text:'🔗 اتصال حساب بله',callback_data:'mg:staffchat'}],[{text:'🗑 حذف آرایشگر',callback_data:'mg:staffdel'}],[{text:'↩️ بازگشت',callback_data:'mg:staff'}]]});}
 if(task==='staffedit'&&role==='owner'){const ss=await getSession(chat);const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(ss.staff_id));if(!x)return send(token,chat,'آرایشگر پیدا نشد.');await setSession(chat,{mg:'staff_edit_name',staff_id:x.id});return send(token,chat,'نام جدید آرایشگر را وارد کن:');}
 if(task==='staffchat'&&role==='owner'){const ss=await getSession(chat);const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(ss.staff_id));if(!x)return send(token,chat,'آرایشگر پیدا نشد.');await setSession(chat,{mg:'staff_chat_id',staff_id:x.id});return send(token,chat,'شناسه عددی حساب بله آرایشگر را وارد کن. آرایشگر می‌تواند با دکمه «شناسه اتصال» آن را برایت بفرستد.');}
 if(task==='staffdel'&&role==='owner'){const ss=await getSession(chat);const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(ss.staff_id));if(!x)return send(token,chat,'آرایشگر پیدا نشد.');return send(token,chat,'حذف آرایشگر «'+x.name+'»؟ خدمات، شیفت‌ها، تعطیلات، تخفیف‌ها و نمونه‌کارهای او حذف می‌شود؛ نوبت‌های تاریخی باقی می‌مانند.',{inline_keyboard:[[{text:'بله، حذف شود',callback_data:'mg:staffconfirm'},{text:'انصراف',callback_data:'mg:home'}]]});}
 if(task==='staffconfirm'&&role==='owner'){const ss=await getSession(chat);const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(ss.staff_id));if(!x)return send(token,chat,'آرایشگر پیدا نشد.');const id=Number(x.id);db.operators=(db.operators||[]).filter((v:Obj)=>Number(v.id)!==id);for(const key of ['services','intervals','off_days','portfolios','discounts'])db[key]=(db[key]||[]).filter((v:Obj)=>Number(v.operator_id)!==id);await saveDb(db);await clearSession(chat);return send(token,chat,'✅ آرایشگر و اطلاعات قابل حذف او پاک شد؛ سوابق نوبت‌ها حفظ شد.',manageKeyboard(role));}
 if(task==='addstaff'&&role==='owner'){await setSession(chat,{mg:'staff_name'});return send(token,chat,'نام آرایشگر را وارد کن:');}
 if(task==='mine'&&role==='barber'){const sh=(db.intervals||[]).filter((x:Obj)=>Number(x.operator_id)===own);const od=(db.off_days||[]).filter((x:Obj)=>Number(x.operator_id)===own);return send(token,chat,'📋 برنامه کاری شما\n\n🕒 شیفت‌ها\n'+(sh.map((x:Obj)=>x.date+' | '+x.start_time+' تا '+x.end_time).join('\n')||'شیفتی ثبت نشده')+'\n\n⛔ تعطیلات\n'+(od.map((x:Obj)=>x.date).join('\n')||'تعطیلی ثبت نشده'),manageKeyboard(role));}
 if(task==='salon'&&role==='owner'){return send(token,chat,'کدام اطلاعات سالن را می‌خواهی ویرایش کنی؟',{inline_keyboard:[[{text:'📞 تلفن',callback_data:'mg:salonfield:phone'},{text:'📍 آدرس',callback_data:'mg:salonfield:address'}],[{text:'📷 اینستاگرام',callback_data:'mg:salonfield:instagram'},{text:'🗺 لینک نقشه',callback_data:'mg:salonfield:map_url'}],[{text:'🏷 نام سالن',callback_data:'mg:salonfield:name'},{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='salonfield'&&role==='owner'){await setSession(chat,{mg:'salon_field_value',salon_field:p[2]});return send(token,chat,'مقدار جدید را وارد کن:');}
 if(task==='target'&&role==='owner'){const target=(db.operators||[]).find((x:Obj)=>Number(x.id)===Number(p[2])&&['barber','operator'].includes(String(x.role||'')));const ss=await getSession(chat);if(!target||!ss.mg_task)return send(token,chat,'آرایشگر پیدا نشد.',manageKeyboard(role));return manageStart(token,chat,db,role,target,ss.mg_task,Number(target.id));}
 if(['addservice','editservice','delservice','addshift','offday','deloffday','delshift','adddiscount','deldiscount','addwork','delwork','profile','password','advance'].includes(task)){
  if(role==='owner'){const people=barberList(db);if(!people.length)return send(token,chat,'ابتدا آرایشگر اضافه کن.',manageKeyboard(role));await setSession(chat,{mg_task:task});return send(token,chat,'آرایشگر موردنظر را انتخاب کن:',{inline_keyboard:[...people.map((x:Obj)=>[{text:String(x.name),callback_data:'mg:target:'+x.id}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
  return manageStart(token,chat,db,role,op,task,own);
 }
 if(task==='date'){const ss=await getSession(chat);ss.date=p[2];if(ss.mg_task==='offday'){db.off_days=db.off_days||[];if(!(db.off_days||[]).some((x:Obj)=>Number(x.operator_id)===Number(ss.operator_id)&&x.date===ss.date))db.off_days.push({id:'off_'+Date.now(),operator_id:Number(ss.operator_id),date:ss.date});await saveDb(db);await clearSession(chat);return send(token,chat,'✅ روز تعطیل ثبت شد: '+ss.date,manageKeyboard(role));}return send(token,chat,'ساعت شروع را انتخاب کن:',mgTimes('start'));}
 if(task==='start'){const ss=await getSession(chat);ss.start=p[2].replace('-',':');ss.mg='shift_end';await setSession(chat,ss);return send(token,chat,'ساعت پایان را انتخاب کن:',mgTimes('end',ss.start));}
 if(task==='end'){const ss=await getSession(chat);const end=p[2].replace('-',':');if(toMins(end)<=toMins(ss.start))return send(token,chat,'ساعت پایان باید بعد از شروع باشد.');db.intervals=db.intervals||[];if(db.intervals.some((x:Obj)=>Number(x.operator_id)===Number(ss.operator_id)&&x.date===ss.date&&toMins(ss.start)<toMins(x.end_time)&&toMins(end)>toMins(x.start_time)))return send(token,chat,'این شیفت با برنامه قبلی تداخل دارد.');db.intervals.push({id:'int_'+Date.now(),operator_id:Number(ss.operator_id),date:ss.date,start_time:ss.start,end_time:end});await saveDb(db);await clearSession(chat);return send(token,chat,'✅ شیفت ثبت شد: '+ss.date+'، '+ss.start+' تا '+end,manageKeyboard(role));}
 if(task==='service'){const ss=await getSession(chat);const item=(db.services||[]).find((x:Obj)=>String(x.id)===p[2]&&Number(x.operator_id)===Number(ss.operator_id));if(!item)return send(token,chat,'خدمت پیدا نشد.');if(ss.mg_task==='delservice'){db.services=(db.services||[]).filter((x:Obj)=>x!==item);await saveDb(db);await clearSession(chat);return send(token,chat,'✅ خدمت حذف شد.',manageKeyboard(role));}ss.item_id=item.id;ss.title=item.title;ss.mg='edit_title';await setSession(chat,ss);return send(token,chat,'نام جدید خدمت را وارد کن:');}
 if(task==='off'){const ss=await getSession(chat);const date=p[2];const before=(db.off_days||[]).length;db.off_days=(db.off_days||[]).filter((x:Obj)=>!(Number(x.operator_id)===Number(ss.operator_id)&&String(x.date)===date));await saveDb(db);await clearSession(chat);return send(token,chat,before===db.off_days.length?'تعطیلی پیدا نشد.':'✅ روز تعطیل حذف شد.',manageKeyboard(role));}
 if(task==='shift'){const ss=await getSession(chat);const item=(db.intervals||[]).find((x:Obj)=>String(x.id)===p[2]&&Number(x.operator_id)===Number(ss.operator_id));if(!item)return send(token,chat,'شیفت پیدا نشد.');db.intervals=(db.intervals||[]).filter((x:Obj)=>x!==item);await saveDb(db);await clearSession(chat);return send(token,chat,'✅ شیفت حذف شد.',manageKeyboard(role));}
 if(task==='discount'){const ss=await getSession(chat);const item=(db.discounts||[]).find((x:Obj)=>String(x.code).toUpperCase()===decodeURIComponent(p[2]).toUpperCase()&&Number(x.operator_id)===Number(ss.operator_id));if(!item)return send(token,chat,'تخفیف پیدا نشد.');db.discounts=(db.discounts||[]).filter((x:Obj)=>x!==item);await saveDb(db);await clearSession(chat);return send(token,chat,'✅ تخفیف حذف شد.',manageKeyboard(role));}
 if(task==='work'){const ss=await getSession(chat);const item=(db.portfolios||[]).find((x:Obj)=>String(x.id)===p[2]&&Number(x.operator_id)===Number(ss.operator_id));if(!item)return send(token,chat,'نمونه‌کار پیدا نشد.');db.portfolios=(db.portfolios||[]).filter((x:Obj)=>x!==item);await saveDb(db);await clearSession(chat);return send(token,chat,'✅ نمونه‌کار حذف شد.',manageKeyboard(role));}
 if(task==='discounttype'){const ss=await getSession(chat);ss.discount_type=p[2];ss.mg='discount_value';await setSession(chat,ss);return send(token,chat,p[2]==='percent'?'درصد تخفیف را وارد کن (۱ تا ۱۰۰):':'مبلغ تخفیف به تومان را وارد کن:');}
 return send(token,chat,'گزینه معتبر نیست.',manageKeyboard(role));
}
function mgTimes(mode:string,start?:string){const a:string[]=[];for(let h=7;h<=23;h++)for(const m of [0,30]){const t=String(h).padStart(2,'0')+':'+String(m).padStart(2,'0');if(mode!=='end'||toMins(t)>toMins(start||'00:00'))a.push(t.replace(':','-'));}return {inline_keyboard:[...Array.from({length:Math.ceil(a.length/3)},(_,i)=>a.slice(i*3,i*3+3).map(t=>({text:t.replace('-',':'),callback_data:'mg:'+mode+':'+t}))),[{text:'↩️ لغو',callback_data:'mg:home'}]]};}
async function manageStart(token:string,chat:string,db:Obj,role:Role,op:Obj|undefined,task:string,id:number){
 const target=role==='owner'?id:Number(op?.id);if(!target)return send(token,chat,'حساب آرایشگر مشخص نیست.');const list=(key:string)=>(db[key]||[]).filter((x:Obj)=>Number(x.operator_id)===target);await setSession(chat,{mg_task:task,operator_id:target});
 if(task==='addservice'){await setSession(chat,{mg_task:task,operator_id:target,mg:'service_title'});return send(token,chat,'✂️ نام خدمت را وارد کن:');}
 if(task==='editservice'||task==='delservice'){const a=list('services');return send(token,chat,a.length?'خدمت موردنظر را انتخاب کن:':'خدمتی ثبت نشده.',{inline_keyboard:[...a.map((x:Obj)=>[{text:x.title+' | '+x.duration+' دقیقه | '+toman(x.price),callback_data:'mg:service:'+x.id}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='addshift'||task==='offday')return send(token,chat,'روز موردنظر را انتخاب کن:',{inline_keyboard:[...shamsiDays().map((x:any)=>[{text:x.label,callback_data:'mg:date:'+x.date}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});
 if(task==='delshift'){const a=list('intervals');return send(token,chat,a.length?'شیفت موردنظر را انتخاب کن:':'شیفتی ثبت نشده.',{inline_keyboard:[...a.map((x:Obj)=>[{text:x.date+' | '+x.start_time+' تا '+x.end_time,callback_data:'mg:shift:'+x.id}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='deloffday'){const a=list('off_days');return send(token,chat,a.length?'روز تعطیلی را که می‌خواهی برداری انتخاب کن:':'روز تعطیلی ثبت نشده.',{inline_keyboard:[...a.map((x:Obj)=>[{text:x.date,callback_data:'mg:off:'+x.date}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='adddiscount'){await setSession(chat,{mg_task:task,operator_id:target,mg:'discount_code'});return send(token,chat,'کد تخفیف انگلیسی را بنویس:');}
 if(task==='deldiscount'){const a=list('discounts');return send(token,chat,a.length?'کد تخفیف را انتخاب کن:':'تخفیفی ثبت نشده.',{inline_keyboard:[...a.map((x:Obj)=>[{text:x.code,callback_data:'mg:discount:'+encodeURIComponent(String(x.code))}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='addwork'){await setSession(chat,{mg_task:task,operator_id:target,mg:'work_title'});return send(token,chat,'عنوان نمونه‌کار را بنویس؛ سپس عکس را ارسال کن.');}
 if(task==='delwork'){const a=list('portfolios');return send(token,chat,a.length?'نمونه‌کار را انتخاب کن:':'نمونه‌کاری ثبت نشده.',{inline_keyboard:[...a.map((x:Obj)=>[{text:String(x.title||'نمونه‌کار'),callback_data:'mg:work:'+x.id}]),[{text:'↩️ بازگشت',callback_data:'mg:home'}]]});}
 if(task==='profile'){await setSession(chat,{mg_task:task,operator_id:target,mg:'profile_phone'});return send(token,chat,'شماره موبایل را وارد کن:');}
 if(task==='password'){if(role==='owner'){const pass=randomBytes(9).toString('base64url');op!.password=hashPassword(pass);await saveDb(db);return send(token,chat,'🔐 رمز موقت جدید آرایشگر: '+pass+'\nاین رمز را امن و خصوصی به آرایشگر تحویل بده.',manageKeyboard(role));}await setSession(chat,{mg:'password_old'});return send(token,chat,'رمز فعلی حساب را وارد کن:');}
 if(task==='advance'){await setSession(chat,{mg_task:task,operator_id:target,mg:'advance'});return send(token,chat,'چند ساعت قبل از نوبت رزرو مجاز باشد؟ عدد ۰ تا ۱۶۸ را وارد کن:');}
}

async function action(token: string, chat: string, sender: string, db: Obj, role: Role, op: Obj | undefined, data: string) {
  if(data==='mg:myid'&&role==='barber')return send(token,chat,'🔗 شناسه اتصال حساب بله شما:\n'+sender+'\n\nاین شناسه را برای مدیر سالن بفرست تا حساب شما به پنل متصل شود.',keyboard(role));
  if(data.startsWith('mg:')){if(role!=='owner'&&role!=='barber')return send(token,chat,'دسترسی مجاز نیست.');return manageAction(token,chat,sender,db,role,op,data);}
  const ownId = Number(op?.id); const isOwner = role === 'owner';
  if (data === 'menu') return send(token, chat, menuText(role, op), keyboard(role));
  if (data === 'customer:link' && role === 'customer') {
    await setSession(chat, { step: 'customer_link_phone' });
    return send(token, chat, '🔔 اتصال امن شماره تماس\\n\\nبرای دریافت رسید پرداخت، یادآوری نوبت و مشاهده رزروهای سایت در همین گفت‌وگو، شماره‌ای را که هنگام رزرو وارد می‌کنی به اشتراک بگذار.\\n\\n🔒 شماره فقط برای تطبیق رزروهای خودت استفاده می‌شود.', {
      keyboard: [[{ text: '📲 اشتراک‌گذاری شماره خودم', request_contact: true }], [{ text: 'انصراف' }]],
      resize_keyboard: true,
      one_time_keyboard: true
    });
  }
  if (data === 'help') return send(token, chat, role === 'owner' ? '👑 مدیریت سالن، پرسنل، خدمات، شیفت‌ها، تخفیف‌ها و نوبت‌ها از داخل همین ربات انجام می‌شود. از دکمه «مدیریت مستقل در بله» استفاده کن.' : role === 'barber' ? '💈 خدمات، شیفت‌ها، تعطیلات، تخفیف، نمونه‌کار و اطلاعات حساب را از منوی «مدیریت مستقل در بله» انجام بده. نیازی به سایت یا دستور متنی نیست.' : 'برای رزرو نوبت، پیگیری، مشاهده خدمات و آرایشگران از دکمه‌های همین ربات استفاده کن.');
  if (data === 'public:services') { const rows = (db.services || []).map((s: Obj) => { const b = (db.operators || []).find((x: Obj) => Number(x.id) === Number(s.operator_id)); return `• ${s.title} — ${toman(s.price)} / ${s.duration || 30} دقیقه (${b?.name || 'آرایشگر'})`; }); return send(token, chat, rows.length ? `✂️ خدمات و تعرفه‌ها\n\n${rows.join('\n')}` : 'خدمتی ثبت نشده است.', keyboard(role)); }
  if (data === 'public:barbers') { const rows = barberList(db); return send(token, chat, rows.length ? `💈 آرایشگران\n\n${rows.map((x: Obj) => `• ${x.name}`).join('\n')}` : 'آرایشگری ثبت نشده است.', keyboard(role)); }
  if (data === 'public:contact') { const i = db.salon_info || {}; return send(token, chat, `☎️ ارتباط با سالن\nتلفن: ${i.phone || '-'}\nآدرس: ${i.address || '-'}\nاینستاگرام: ${i.instagram || '-'}\nنقشه: ${i.map_url || '-'}\n\n📌 قوانین مراجعه\n${i.arrival_rule || ''}\n${i.cancellation_rule || ''}`); }
  if (data === 'customer:track') { await setSession(chat, { step: 'track' }); return send(token, chat, 'کد پیگیری نوبت را ارسال کن:'); }
  if (data === 'customer:bookings') { const list = (db.bookings || []).filter((b: Obj) => String(b.customer_chat_id || '') === sender).slice(0, 10); return send(token, chat, list.length ? `📋 نوبت‌های ثبت‌شده با همین حساب بله:\n\n${list.map((b: Obj) => bookingText(b, db)).join('\n\n━━━━━━━━━━\n\n')}` : 'نوبتی به حساب بله شما متصل نیست. برای نوبت‌های قبلی از کد پیگیری /status استفاده کن.', keyboard(role)); }
  if (data.startsWith('admin:')) {
    if (role !== 'admin') return send(token, chat, '⛔ دسترسی این بخش برای حساب شما فعال نیست.');
    const part = data.split(':')[1];
    const permissions = adminPermissions(db, sender);
    const needs: Record<string, string> = { today: 'bookings', bookings: 'bookings', pending: 'bookings', staff: 'staff', services: 'services', shifts: 'schedule', portfolio: 'portfolio' };
    const required = needs[part];
    if (!required || !permissions.includes(required)) return send(token, chat, '⛔ این قابلیت در سطح دسترسی شما فعال نشده است.', keyboard(role));
    if (part === 'today') {
      const today = jalaliTodayKey();
      const rows = (db.bookings || []).filter((b: Obj) => !b.is_test && b.date === today && !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())).sort((a: Obj, b: Obj) => String(a.start_time || '').localeCompare(String(b.start_time || '')));
      return send(token, chat, `📅 برنامه امروز سالن\\n${today}\\n\\n${rows.map((b: Obj) => bookingText(b, db)).join('\\n\\n━━━━━━━━━━\\n\\n') || 'امروز نوبتی ثبت نشده است.'}`, keyboard(role));
    }
    if (part === 'bookings' || part === 'pending') {
      const rows = (db.bookings || []).filter((b: Obj) => !b.is_test && !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase()) && (part !== 'pending' || !paid(b))).sort((a: Obj, b: Obj) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, 20);
      return send(token, chat, `${part === 'pending' ? '⏳ در انتظار پرداخت' : '🗓 نوبت‌های اخیر'}\\n\\n${rows.map((b: Obj) => bookingText(b, db)).join('\\n\\n━━━━━━━━━━\\n\\n') || 'موردی وجود ندارد.'}`, keyboard(role));
    }
    if (part === 'staff') return send(token, chat, `👥 تیم سالن\\n\\n${barberList(db).map((x: Obj) => `• ${x.name} | ${x.username || '—'}`).join('\\n') || 'تیمی ثبت نشده است.'}`, keyboard(role));
    if (part === 'services') return send(token, chat, `✂️ خدمات\\n\\n${(db.services || []).map((x: Obj) => `• ${x.title} | ${toman(x.price)} | ${x.duration || 30} دقیقه`).join('\\n') || 'خدمتی ثبت نشده است.'}`, keyboard(role));
    if (part === 'shifts') return send(token, chat, `🕒 شیفت‌ها\\n\\n${(db.intervals || []).slice(0, 30).map((x: Obj) => `${x.date} | ${x.start_time}-${x.end_time} | ${(db.operators || []).find((o: Obj) => Number(o.id) === Number(x.operator_id))?.name || '—'}`).join('\\n') || 'شیفتی ثبت نشده است.'}`, keyboard(role));
    if (part === 'portfolio') return send(token, chat, `🖼 نمونه‌کارها\\n\\n${(db.portfolios || []).slice(0, 30).map((x: Obj) => `${x.id} | ${x.title}`).join('\\n') || 'نمونه‌کاری ثبت نشده است.'}`, keyboard(role));
  }
  if (data.startsWith('owner:')) {
    if (!isOwner) return send(token, chat, '⛔ این بخش فقط برای مدیر کل است.');
    const part = data.split(':')[1];
    if (part === 'today') {
      const today = jalaliTodayKey();
      const rows = (db.bookings || []).filter((b: Obj) => !b.is_test && b.date === today && !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())).sort((a: Obj, b: Obj) => String(a.start_time || '').localeCompare(String(b.start_time || '')));
      const paidCount = rows.filter(paid).length;
      const body = rows.map((b: Obj) => {
        const name = (db.operators || []).find((x: Obj) => Number(x.id) === Number(b.operator_id))?.name || b.operator_name || '—';
        return `• ${b.start_time || '—'} | ${b.customer_name || 'مشتری'} | ${name} | ${paid(b) ? '✅' : '🕓'}`;
      }).join('\\n') || 'برای امروز نوبتی ثبت نشده است.';
      return send(token, chat, `📅 برنامه امروز سالن\\n${today}\\n\\n👥 تعداد نوبت: ${rows.length} | پرداخت موفق: ${paidCount}\\n\\n${body}`, keyboard(role));
    }
    if (part === 'pending') {
      const rows = (db.bookings || []).filter((b: Obj) => !b.is_test && !paid(b) && !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())).sort((a: Obj, b: Obj) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, 15);
      const total = rows.reduce((sum: number, b: Obj) => sum + Number(b.amount || 0), 0);
      return send(token, chat, `⏳ نوبت‌های در انتظار پرداخت\\nتعداد: ${rows.length} | مبلغ این فهرست: ${toman(total)}\\n\\n${rows.map((b: Obj) => bookingText(b, db)).join('\\n\\n━━━━━━━━━━\\n\\n') || 'موردی وجود ندارد.'}`, keyboard(role));
    }
    if (part === 'stats') { const all = db.bookings || []; const paidRows = all.filter(paid); const revenue = paidRows.reduce((n: number, b: Obj) => n + Number(b.amount || 0), 0); return send(token, chat, `📊 گزارش کل سالن\n\n👥 آرایشگران: ${barberList(db).length}\n📅 کل نوبت‌ها: ${all.length}\n✅ پرداخت‌شده: ${paidRows.length}\n🕓 در انتظار پرداخت: ${all.length - paidRows.length}\n💰 مجموع پرداخت موفق: ${toman(revenue)}`, keyboard(role)); }
    if (part === 'revenue') {
      const month = jalaliMonthKey();
      const all = (db.bookings || []).filter((b: Obj) => !b.is_test && !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase()));
      const paidRows = all.filter(paid);
      const monthRows = paidRows.filter((b: Obj) => String(b.date || '').startsWith(month));
      const total = (rows: Obj[]) => rows.reduce((sum: number, b: Obj) => sum + Number(b.amount || 0), 0);
      const staff = barberList(db).map((person: Obj) => {
        const rows = monthRows.filter((b: Obj) => Number(b.operator_id) === Number(person.id));
        const pending = all.filter((b: Obj) => Number(b.operator_id) === Number(person.id) && !paid(b));
        return { name: person.name, count: rows.length, amount: total(rows), pending: pending.length };
      }).sort((a: any, b: any) => b.amount - a.amount);
      const details = monthRows.slice().sort((a: Obj, b: Obj) => String(b.paid_at || b.created_at || '').localeCompare(String(a.paid_at || a.created_at || ''))).slice(0, 12);
      const staffText = staff.map((x: any) => `• ${x.name}: ${toman(x.amount)} | ${x.count} پرداخت موفق | ${x.pending} در انتظار`).join('\n') || 'پرسنلی ثبت نشده';
      const detailText = details.map((b: Obj) => {
        const person = staff.find((x: any) => Number((db.operators || []).find((o: Obj) => o.name === x.name)?.id) === Number(b.operator_id));
        const opName = (db.operators || []).find((o: Obj) => Number(o.id) === Number(b.operator_id))?.name || b.operator_name || '—';
        return `• ${b.date} ${b.start_time || ''} | ${opName} | ${b.customer_name || 'مشتری'} | ${toman(b.amount)} | کد ${b.ref_id || b.id}`;
      }).join('\n') || 'پرداختی در این ماه ثبت نشده است';
      return send(token, chat, `📈 گزارش تفصیلی درآمد سالن\nماه شمسی: ${month}\n\n💰 درآمد قطعی کل: ${toman(total(monthRows))}\n🧾 تعداد پرداخت موفق: ${monthRows.length}\n📚 مجموع پرداخت‌های تمام دوره‌ها: ${toman(total(paidRows))}\n\n👥 سهم هر آرایشگر در ماه جاری:\n${staffText}\n\n🧾 آخرین ریز پرداخت‌ها:\n${detailText}\n\nℹ️ فقط پرداخت‌های تأییدشده محاسبه شده‌اند؛ نوبت آزمایشی و لغوشده حذف شده است.`, keyboard(role));
    }
    if (part === 'bookings') { const all = (db.bookings || []).slice().sort((a: Obj, b: Obj) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, 15); return send(token, chat, all.length ? `📅 آخرین نوبت‌ها\n\n${all.map((b: Obj) => bookingText(b, db)).join('\n\n━━━━━━━━━━\n\n')}` : 'نوبتی ثبت نشده است.', keyboard(role)); }
    if (part === 'admins') {
      const admins = (db.bale_admins || []).filter((x: Obj) => x.active !== false);
      const lines = admins.map((x: Obj) => `• ${x.name || 'مدیر اجرایی'} | شناسه: ${x.chat_id} | دسترسی: ${(x.permissions || []).join('، ') || 'بدون دسترسی'}`).join('\\n') || 'هنوز مدیری تعریف نشده است.';
      return send(token, chat, `🛡️ مدیران اجرایی\\n\\n${lines}\\n\\nافزودن مدیر:\\n/adminadd شناسه‌بله|نام|bookings,schedule,services,portfolio\\n\\nحذف دسترسی:\\n/admindel شناسه‌بله\\n\\nدسترسی مالی، تنظیمات اصلی و مدیریت مدیران فقط با مدیر کل است.`, keyboard(role));
    }
    if (part === 'staff') { const rows = barberList(db); return send(token, chat, rows.length ? `👥 آرایشگران\n\n${rows.map((x: Obj) => `${x.name} | ${x.username || x.id} | بله: ${x.bale_chat_id || 'وصل نیست'}`).join('\n')}` : 'آرایشگری ثبت نشده است.', keyboard(role)); }
    if (part === 'services') return send(token, chat, (db.services || []).map((s: Obj) => `${s.title} | ${toman(s.price)} | آرایشگر: ${(db.operators || []).find((x: Obj) => Number(x.id) === Number(s.operator_id))?.name || '-'}`).join('\n') || 'خدمتی ثبت نشده است.', keyboard(role));
    if (part === 'info') { const i = db.salon_info || {}; return send(token, chat, `🏢 اطلاعات سالن\nنام: ${i.name || 'سالن پیرایش الف'}\nتلفن: ${i.phone || '-'}\nآدرس: ${i.address || '-'}\nاینستاگرام: ${i.instagram || '-'}\nنقشه: ${i.map_url || '-'}\n\nبرای ویرایش: /setinfo phone|address|instagram|map|welcome`); }
    if (part === 'system') return send(token, chat, `⚙️ وضعیت سیستم\nRedis: ${redisUrl ? 'تنظیم شده' : 'تنظیم نشده (نشست‌ها فقط موقت‌اند)'}\nتوکن بله: ${token ? 'فعال' : 'تنظیم نشده'}\nپرسنل: ${(db.operators || []).length}\nخدمات: ${(db.services || []).length}\nنمونه‌کار: ${(db.portfolios || []).length}\nنوبت: ${(db.bookings || []).length}`, keyboard(role));
    if (part === 'shifts') {
      const rows = (db.intervals || []).slice().sort((a: Obj, b: Obj) => String(a.date).localeCompare(String(b.date))).slice(0, 40);
      const days = (db.off_days || []).slice(0, 30);
      const nameOf = (id: any) => (db.operators || []).find((x: Obj) => Number(x.id) === Number(id))?.name || 'نامشخص';
      const shiftText = rows.map((x: Obj) => String(nameOf(x.operator_id)) + ' | ' + x.date + ' | ' + x.start_time + '-' + x.end_time + ' | ' + x.id).join('\n') || 'شیفتی ثبت نشده';
      const dayText = days.map((x: Obj) => String(nameOf(x.operator_id)) + ' | ' + x.date).join('\n') || 'تعطیلی ثبت نشده';
      return send(token, chat, '🕒 برنامه کاری سالن\n\n' + shiftText + '\n\n⛔ تعطیلات\n' + dayText + '\n\nمدیریت: /addshift و /offday', keyboard(role));
    }
    if (part === 'discounts') {
      const rows = (db.discounts || []).map((x: Obj) => String(x.code) + ' | ' + x.type + ' ' + x.value + ' | ' + ((db.operators || []).find((o: Obj) => Number(o.id) === Number(x.operator_id))?.name || 'عمومی') + ' | ' + (x.active === false ? 'غیرفعال' : 'فعال'));
      return send(token, chat, rows.join('\n') || 'تخفیفی ثبت نشده است.', keyboard(role));
    }
    if (part === 'portfolio') {
      const rows = (db.portfolios || []).slice(0, 40).map((x: Obj) => String(x.id) + ' | ' + x.title + ' | ' + ((db.operators || []).find((o: Obj) => Number(o.id) === Number(x.operator_id))?.name || 'نامشخص'));
      return send(token, chat, rows.join('\n') || 'نمونه‌کاری ثبت نشده است.', keyboard(role));
    }
    if (part === 'payments') {
      const all = (db.bookings || []).filter((x: Obj) => !x.is_test);
      const paidRows = all.filter(paid);
      const pending = all.filter((x: Obj) => !paid(x));
      const paidTotal = paidRows.reduce((n: number, x: Obj) => n + Number(x.amount || 0), 0);
      const pendingTotal = pending.reduce((n: number, x: Obj) => n + Number(x.amount || 0), 0);
      return send(token, chat, '💳 گزارش پرداخت\nموفق: ' + paidRows.length + ' | ' + toman(paidTotal) + '\nدر انتظار: ' + pending.length + ' | ' + toman(pendingTotal) + '\n\nبرای تأیید پرداخت دستی: /confirm شناسه‌نوبت|کدپرداخت', keyboard(role));
    }
  }
  if (data.startsWith('barbertheme:')) {
    if (role !== 'barber' || !op) return send(token, chat, '⛔ این تنظیم فقط برای حساب آرایشگر فعال است.');
    const [, field, value] = data.split(':');
    if (field === 'accent') {
      const allowed = ['silver', 'gold', 'copper', 'emerald', 'ivory'];
      if (!allowed.includes(value)) return send(token, chat, 'رنگ انتخاب‌شده معتبر نیست.', keyboard(role));
      op.theme_accent = value;
    } else if (field === 'mode') {
      if (!['dark', 'light'].includes(value)) return send(token, chat, 'حالت نمایش معتبر نیست.', keyboard(role));
      op.theme_mode = value;
    } else {
      return send(token, chat, 'گزینه نامعتبر است.', keyboard(role));
    }
    await saveDb(db);
    return send(token, chat, `✅ ظاهر صفحه اختصاصی شما ذخیره شد.\nرنگ: ${op.theme_accent || 'gold'}\nحالت: ${op.theme_mode || 'dark'}\n\nمشتریان از این پس صفحه شما را با همین هویت بصری می‌بینند.`, keyboard(role));
  }
  if (data.startsWith('barber:')) {
    if (role !== 'barber' || !op) return send(token, chat, '⛔ این بخش مخصوص آرایشگر متصل‌شده است.');
    const part = data.split(':')[1];
    if (part === 'theme') {
      const currentAccent = String(op.theme_accent || 'gold');
      const currentMode = String(op.theme_mode || 'dark');
      return send(token, chat, `🎨 هویت بصری صفحه شما\n\nرنگ فعلی: ${currentAccent}\nحالت فعلی: ${currentMode === 'light' ? 'روشن' : 'تاریک'}\n\nیک رنگ انتخاب کنید:`, {
        inline_keyboard: [
          [{text:'🌙 نقره‌ای',callback_data:'barbertheme:accent:silver'},{text:'✨ طلایی',callback_data:'barbertheme:accent:gold'}],
          [{text:'🟤 مسی',callback_data:'barbertheme:accent:copper'},{text:'🌿 زمردی',callback_data:'barbertheme:accent:emerald'}],
          [{text:'🤍 عاجی',callback_data:'barbertheme:accent:ivory'}],
          [{text:'🌙 حالت تاریک',callback_data:'barbertheme:mode:dark'},{text:'☀️ حالت روشن',callback_data:'barbertheme:mode:light'}],
          [{text:'↩️ بازگشت به منو',callback_data:'mg:home'}]
        ]
      });
    }
    if (part === 'today') {
      const today = jalaliTodayKey();
      const rows = (db.bookings || []).filter((b: Obj) => Number(b.operator_id) === ownId && !b.is_test && b.date === today && !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())).sort((a: Obj, b: Obj) => String(a.start_time || '').localeCompare(String(b.start_time || '')));
      return send(token, chat, `📅 برنامه امروز شما\\n${today}\\n\\n${rows.map((b: Obj) => bookingText(b, db)).join('\\n\\n━━━━━━━━━━\\n\\n') || 'امروز نوبتی برای شما ثبت نشده است.'}`, keyboard(role));
    }
    if (part === 'bookings') { const list = (db.bookings || []).filter((b: Obj) => Number(b.operator_id) === ownId).slice(0, 15); return send(token, chat, list.length ? `📅 نوبت‌های شما\n\n${list.map((b: Obj) => bookingText(b, db)).join('\n\n━━━━━━━━━━\n\n')}` : 'نوبتی برای شما ثبت نشده است.', keyboard(role)); }
    if (part === 'stats') {
      const list = (db.bookings || []).filter((b: Obj) => Number(b.operator_id) === ownId && !b.is_test && !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase()));
      const paidRows = list.filter(paid);
      const month = jalaliMonthKey();
      const monthPaid = paidRows.filter((b: Obj) => String(b.date || '').startsWith(month));
      const sum = (rows: Obj[]) => rows.reduce((n: number, b: Obj) => n + Number(b.amount || 0), 0);
      const details = monthPaid.slice().sort((a: Obj, b: Obj) => String(b.paid_at || b.created_at || '').localeCompare(String(a.paid_at || a.created_at || ''))).slice(0, 12);
      const lines = details.map((b: Obj) => `• ${b.date} | ${b.start_time || '—'} | ${b.customer_name || 'مشتری'} | ${toman(b.amount)} | ${b.ref_id || b.id}`).join('\n') || 'پرداخت موفقی در ماه جاری ندارید.';
      return send(token, chat, `📊 گزارش عملکرد و درآمد شما\n👤 ${op?.name || 'آرایشگر'}\n📆 ماه شمسی: ${month}\n\n💰 درآمد قطعی این ماه: ${toman(sum(monthPaid))}\n🧾 پرداخت موفق این ماه: ${monthPaid.length}\n💵 درآمد قطعی کل دوره: ${toman(sum(paidRows))}\n📚 کل نوبت‌ها: ${list.length}\n🕓 در انتظار پرداخت: ${list.filter((b: Obj) => !paid(b)).length}\n\n🧾 ریز پرداخت‌های اخیر:\n${lines}\n\nفقط پرداخت‌های تأییدشده محاسبه شده‌اند.`, keyboard(role));
    }
    if (part === 'services') { const rows = (db.services || []).filter((x: Obj) => Number(x.operator_id) === ownId); return send(token, chat, rows.length ? `✂️ خدمات شما\n\n${rows.map((x: Obj) => `${x.id} | ${x.title} | ${x.duration} دقیقه | ${toman(x.price)}`).join('\n')}` : 'خدمتی ثبت نشده است.', keyboard(role)); }
    if (part === 'shifts') { const rows = (db.intervals || []).filter((x: Obj) => Number(x.operator_id) === ownId); const days = (db.off_days || []).filter((x: Obj) => Number(x.operator_id) === ownId); return send(token, chat, `🕒 شیفت‌ها\n${rows.map((x: Obj) => `${x.id}: ${x.date} ${x.start_time}-${x.end_time}`).join('\n') || 'شیفتی ثبت نشده'}\n\n⛔ روزهای تعطیل\n${days.map((x: Obj) => x.date).join('\n') || 'تعطیلی ثبت نشده'}`, keyboard(role)); }
    if (part === 'portfolio') { const rows = (db.portfolios || []).filter((x: Obj) => Number(x.operator_id) === ownId); return send(token, chat, rows.length ? `🖼 نمونه‌کارها\n${rows.map((x: Obj) => `${x.id} | ${x.title}`).join('\n')}\n\nبرای افزودن: /addwork عنوان (سپس عکس را بفرست)\nبرای حذف: /delwork شناسه` : 'نمونه‌کاری ثبت نشده. برای افزودن: /addwork عنوان و سپس ارسال عکس.'); }
    if (part === 'discounts') { const rows = (db.discounts || []).filter((x: Obj) => Number(x.operator_id) === ownId); return send(token, chat, rows.length ? rows.map((x: Obj) => `${x.code} | ${x.type} ${x.value} | ${x.active === false ? 'غیرفعال' : 'فعال'}`).join('\n') : 'تخفیفی ثبت نشده است.'); }
    if (part === 'profile') return send(token, chat, `👤 ${op.name}\nتلفن: ${op.phone || '-'}\nاینستاگرام: ${op.instagram || '-'}\nحداقل زمان رزرو: ${op.min_advance_hours || 0} ساعت\nشناسه بله متصل: ${op.bale_chat_id || '-'}`);
  }
  if (data.startsWith('pay:check:')) return checkPayment(token, chat, sender, role, op, data.split(':').slice(2).join(':'));
  return send(token, chat, 'درخواست نامعتبر است. /menu را بفرست.');
}
async function checkPayment(token: string, chat: string, sender: string, role: Role, op: Obj | undefined, bookingId: string) {
  const latest = await getDb(); const b = (latest.bookings || []).find((x: Obj) => String(x.id) === bookingId || String(x.ref_id) === bookingId);
  if (!b) return send(token, chat, 'نوبت پیدا نشد.');
  if (role === 'customer' && String(b.customer_chat_id || '') !== sender) return send(token, chat, '⛔ این نوبت به حساب بله شما متصل نیست.');
  if (role === 'barber' && Number(b.operator_id) !== Number(op?.id)) return send(token, chat, '⛔ اجازه مشاهده وضعیت این نوبت را ندارید.');
  if (paid(b)) {
    if (b.customer_chat_id && !b.customer_bale_notified_at) {
      try {
        await send(token, String(b.customer_chat_id), customerConfirmationText(b, latest), keyboard('customer'));
        b.customer_bale_notified_at = new Date().toISOString();
        await saveDb(latest);
      } catch (error) {
        console.error('Customer confirmation retry from Bale payment check failed:', error);
      }
    }
    return send(token, chat, `✅ پرداخت نوبت تأیید شده است.\\nکد: ${b.ref_id || b.id}`);
  }
  if (!b.tcart_invoice_id) return send(token, chat, `وضعیت پرداخت هنوز قابل استعلام خودکار نیست.\\nکد پیگیری: ${b.ref_id || b.id}`);
  const apiKey = String(latest.salon_info?.tcart_api_key || process.env.TCART_API_KEY || '').trim();
  if (!apiKey) return send(token, chat, 'کلید درگاه پرداخت تنظیم نشده است.');
  try {
    const invoice = await getTcartInvoice({ apiKey, callbackSecret: String(latest.salon_info?.tcart_callback_secret || process.env.TCART_CALLBACK_SECRET || '') }, b.tcart_invoice_id);
    const external = String(invoice.external_order_id || ''); const amount = Number(invoice.base_price_toman ?? invoice.amount_toman ?? invoice.amount ?? 0);
    if (String(invoice.status || '').toLowerCase() === 'paid' && external === String(b.id) && amount === Number(b.amount)) {
      const firstConfirmation = !paid(b);
      b.payment_status = 'PAID'; b.status = 'CONFIRMED'; b.paid_at = b.paid_at || new Date().toISOString(); b.confirmed_at = b.confirmed_at || b.paid_at; b.ref_id = String(invoice.tracking_code || b.ref_id || b.id);
      if (firstConfirmation && b.discount_applied) { const discount = (latest.discounts || []).find((x: Obj) => String(x.code).toUpperCase() === String(b.discount_applied).toUpperCase()); if (discount) discount.usage_count = Number(discount.usage_count || 0) + 1; }
      const barber = (latest.operators || []).find((x: Obj) => Number(x.id) === Number(b.operator_id));
      if (barber?.bale_chat_id && !b.bale_notified_at) { try { await send(token, String(barber.bale_chat_id), `🔔 پرداخت نوبت تأیید شد\nمشتری: ${b.customer_name}\nتاریخ: ${b.date} | ساعت: ${b.start_time}\nخدمات: ${(b.services || []).join('، ')}\nمبلغ: ${toman(b.amount)}`); b.bale_notified_at = new Date().toISOString(); b.notification_status = 'sent'; } catch { b.notification_status = 'failed'; } }
      await saveDb(latest);
      if (b.customer_chat_id && !b.customer_bale_notified_at) {
        try {
          await send(token, String(b.customer_chat_id), customerConfirmationText(b, latest), keyboard('customer'));
          b.customer_bale_notified_at = new Date().toISOString();
          await saveDb(latest);
        } catch (error) {
          console.error('Customer confirmation after Bale status-check payment failed:', error);
        }
      }
      return send(token, chat, `✅ پرداخت با موفقیت از درگاه تأیید شد.\\nکد پیگیری: ${b.ref_id}`);
    }
    return send(token, chat, `🕓 هنوز پرداخت تأیید نشده است.\nوضعیت درگاه: ${invoice.status || 'نامشخص'}\nکد: ${b.ref_id || b.id}`);
  } catch (e: any) { return send(token, chat, `استعلام پرداخت ناموفق بود: ${e.message || 'خطای نامشخص'}`); }
}
async function processText(token: string, chat: string, sender: string, text: string, db: Obj, role: Role, op: Obj | undefined, request: Request) {
  const session = await getSession(chat); const owner = role === 'owner'; const barber = role === 'barber' && Boolean(op); const ownId = Number(op?.id);
  const adminPerms = role === 'admin' ? adminPermissions(db, sender) : [];
  const canAdmin = (permission: string) => role === 'admin' && adminPerms.includes(permission);

  if(session.mg && (barber||owner) && !text.startsWith('/')){
   const step=String(session.mg);const target=(db.operators||[]).find((x:Obj)=>Number(x.id)===Number(session.operator_id||ownId));
   if(step==='staff_edit_name'&&owner){const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(session.staff_id));if(!x)return send(token,chat,'آرایشگر پیدا نشد.');x.name=text;session.mg='staff_edit_phone';await setSession(chat,session);return send(token,chat,'شماره موبایل جدید را وارد کن:');}
   if(step==='staff_edit_phone'&&owner){const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(session.staff_id));if(!x||!/^09\d{9}$/.test(text))return send(token,chat,'شماره موبایل معتبر نیست.');x.phone=text;await saveDb(db);await clearSession(chat);return send(token,chat,'✅ مشخصات آرایشگر ذخیره شد.',manageKeyboard(role));}
   if(step==='staff_chat_id'&&owner){const x=(db.operators||[]).find((v:Obj)=>Number(v.id)===Number(session.staff_id));if(!x||!/^\d{3,30}$/.test(text))return send(token,chat,'شناسه باید فقط شامل عدد باشد.');x.bale_chat_id=text;await saveDb(db);await clearSession(chat);return send(token,chat,'✅ حساب بله آرایشگر متصل شد.',manageKeyboard(role));}
   if(step==='salon_field_value'&&owner){db.salon_info=db.salon_info||{};if(!['phone','address','instagram','map_url','name'].includes(String(session.salon_field)))return send(token,chat,'فیلد نامعتبر است.');db.salon_info[session.salon_field]=text;await saveDb(db);await clearSession(chat);return send(token,chat,'✅ اطلاعات سالن ذخیره شد.',manageKeyboard(role));}
   if(step==='password_old'&&barber){if(!verifyPassword(text,String(op?.password||'')))return send(token,chat,'رمز فعلی درست نیست.');session.mg='password_new';await setSession(chat,session);return send(token,chat,'رمز جدید را وارد کن (حداقل ۶ نویسه):');}
   if(step==='password_new'&&barber){if(text.length<6||text.length>100)return send(token,chat,'رمز باید بین ۶ تا ۱۰۰ نویسه باشد.');op!.password=hashPassword(text);await saveDb(db);await clearSession(chat);return send(token,chat,'✅ رمز حساب تغییر کرد.',manageKeyboard(role));}
   if(step==='staff_name'&&owner){session.staff_name=text;session.mg='staff_username';await setSession(chat,session);return send(token,chat,'نام کاربری انگلیسی برای آرایشگر را وارد کن:');}
   if(step==='staff_username'&&owner){if(!/^[a-zA-Z0-9_]{3,30}$/.test(text)||(db.operators||[]).some((x:Obj)=>String(x.username).toLowerCase()===text.toLowerCase()))return send(token,chat,'نام کاربری نامعتبر یا تکراری است. دوباره وارد کن.');session.staff_username=text;session.mg='staff_phone';await setSession(chat,session);return send(token,chat,'شماره موبایل آرایشگر را وارد کن:');}
   if(step==='staff_phone'&&owner){if(!/^09\d{9}$/.test(text))return send(token,chat,'شماره موبایل معتبر نیست.');const id=Math.max(0,...(db.operators||[]).map((x:Obj)=>Number(x.id)||0))+1;const pass=randomBytes(9).toString('base64url');db.operators=db.operators||[];db.operators.push({id,name:session.staff_name,username:session.staff_username,password:hashPassword(pass),phone:text,role:'barber',min_advance_hours:0,bale_chat_id:''});await saveDb(db);await clearSession(chat);return send(token,chat,'✅ آرایشگر ساخته شد\nنام کاربری: '+session.staff_username+'\nرمز موقت: '+pass,manageKeyboard(role));}
   if(step==='service_title'){if(text.length<2||text.length>80)return send(token,chat,'نام خدمت معتبر نیست.');session.title=text;session.mg='service_duration';await setSession(chat,session);return send(token,chat,'مدت خدمت به دقیقه را وارد کن (مثلاً ۳۰):');}
   if(step==='service_duration'||step==='edit_duration'){const n=Number(text);if(!Number.isInteger(n)||n<5||n>600)return send(token,chat,'مدت باید بین ۵ تا ۶۰۰ دقیقه باشد.');session.duration=n;session.mg=step==='service_duration'?'service_price':'edit_price';await setSession(chat,session);return send(token,chat,'قیمت به تومان را وارد کن (فقط عدد):');}
   if(step==='service_price'||step==='edit_price'){const n=Number(text.replace(/[٬,،\s]/g,''));if(!Number.isSafeInteger(n)||n<0)return send(token,chat,'مبلغ معتبر نیست؛ فقط عدد وارد کن.');if(step==='service_price'){db.services=db.services||[];db.services.push({id:'srv_'+Date.now(),operator_id:Number(session.operator_id),title:session.title,duration:session.duration,price:n});}else{const item=(db.services||[]).find((x:Obj)=>String(x.id)===String(session.item_id)&&Number(x.operator_id)===Number(session.operator_id));if(!item)return send(token,chat,'خدمت پیدا نشد.');Object.assign(item,{title:session.title,duration:session.duration,price:n});}await saveDb(db);await clearSession(chat);return send(token,chat,'✅ خدمت ذخیره شد.',manageKeyboard(role));}
   if(step==='edit_title'){session.title=text;session.mg='edit_duration';await setSession(chat,session);return send(token,chat,'مدت جدید را به دقیقه وارد کن:');}
   if(step==='discount_code'){if(!/^[A-Za-z0-9_-]{3,24}$/.test(text))return send(token,chat,'کد باید ۳ تا ۲۴ حرف انگلیسی یا عدد باشد.');if((db.discounts||[]).some((x:Obj)=>String(x.code).toUpperCase()===text.toUpperCase()))return send(token,chat,'این کد قبلاً ثبت شده.');session.code=text.toUpperCase();session.mg='discount_type';await setSession(chat,session);return send(token,chat,'نوع تخفیف را انتخاب کن:',{inline_keyboard:[[{text:'درصدی',callback_data:'mg:discounttype:percent'},{text:'مبلغ ثابت',callback_data:'mg:discounttype:fixed'}]]});}
   if(step==='discount_value'){const n=Number(text.replace(/[٬,،\s]/g,''));if(!Number.isSafeInteger(n)||n<=0||(session.discount_type==='percent'&&n>100))return send(token,chat,'مقدار تخفیف معتبر نیست.');db.discounts=db.discounts||[];db.discounts.push({code:session.code,operator_id:Number(session.operator_id),type:session.discount_type,value:n,usage_count:0,active:true});await saveDb(db);await clearSession(chat);return send(token,chat,'✅ کد تخفیف ثبت شد.',manageKeyboard(role));}
   if(step==='work_title'){session.title=text;session.step='portfolio_photo';await setSession(chat,session);return send(token,chat,'حالا عکس نمونه‌کار را ارسال کن.');}
   if(step==='profile_phone'){if(!/^09\d{9}$/.test(text))return send(token,chat,'شماره موبایل معتبر نیست.');session.phone=text;session.mg='profile_instagram';await setSession(chat,session);return send(token,chat,'آیدی اینستاگرام را وارد کن یا بنویس «ندارم»:');}
   if(step==='profile_instagram'){if(!target)return send(token,chat,'حساب پیدا نشد.');target.phone=session.phone;target.instagram=text==='ندارم'?'':text.replace(/^@/,'');await saveDb(db);await clearSession(chat);return send(token,chat,'✅ پروفایل ذخیره شد.',manageKeyboard(role));}
   if(step==='advance'){const n=Number(text);if(!Number.isInteger(n)||n<0||n>168||!target)return send(token,chat,'عدد باید بین ۰ تا ۱۶۸ باشد.');target.min_advance_hours=n;await saveDb(db);await clearSession(chat);return send(token,chat,'✅ تنظیم ذخیره شد.',manageKeyboard(role));}
   if(step==='salon_phone'&&owner){db.salon_info=db.salon_info||{};db.salon_info.phone=text;await saveDb(db);await clearSession(chat);return send(token,chat,'✅ شماره سالن ذخیره شد.',manageKeyboard(role));}
  }
  if (text.startsWith('/adminadd ') && owner) {
    const a = text.slice(10).split('|').map((x: string) => x.trim());
    const allowed = ['bookings', 'schedule', 'services', 'portfolio', 'staff'];
    const perms = (a[2] || '').split(',').map((x: string) => x.trim()).filter((x: string) => allowed.includes(x));
    if (a.length !== 3 || !/^\\d{3,30}$/.test(a[0]) || !a[1] || !perms.length) return send(token, chat, 'فرمت: /adminadd شناسه‌بله|نام|bookings,schedule,services,portfolio,staff');
    db.bale_admins = Array.isArray(db.bale_admins) ? db.bale_admins : [];
    if (String(process.env.BALE_OWNER_CHAT_ID || '') === a[0]) return send(token, chat, 'این شناسه مدیر کل است و نیازی به تعریف مدیر اجرایی ندارد.');
    const existing = db.bale_admins.find((x: Obj) => String(x.chat_id) === a[0]);
    if (existing) { existing.name = a[1]; existing.permissions = perms; existing.active = true; }
    else db.bale_admins.push({ chat_id: a[0], name: a[1], permissions: perms, active: true, created_at: new Date().toISOString(), created_by: sender });
    await saveDb(db);
    return send(token, chat, `✅ دسترسی مدیر اجرایی ${a[1]} ثبت شد.\\nمجوزها: ${perms.join('، ')}\\nبرای فعال‌شدن، کاربر /start را در ربات بفرستد.`, keyboard(role));
  }
  if (text.startsWith('/admindel ') && owner) {
    const id = text.slice(10).trim();
    const item = (db.bale_admins || []).find((x: Obj) => String(x.chat_id) === id);
    if (!item) return send(token, chat, 'مدیر اجرایی پیدا نشد.');
    item.active = false; item.revoked_at = new Date().toISOString(); item.revoked_by = sender;
    await saveDb(db);
    return send(token, chat, '✅ دسترسی مدیر اجرایی غیرفعال شد.', keyboard(role));
  }
  const managedOperator = (username: string) => (db.operators || []).find((x: Obj) => String(x.username || '').toLowerCase() === username.trim().toLowerCase() && ['barber', 'operator'].includes(String(x.role || '').toLowerCase()));
  if (text.startsWith('/addoperator ') && owner) { const a = text.slice(13).split('|').map(x => x.trim()); if (a.length !== 3 || !a[0] || !/^[a-zA-Z0-9_]{3,30}$/.test(a[1]) || !/^\d{11}$/.test(a[2])) return send(token, chat, 'فرمت: /addoperator نام|username|موبایل'); if ((db.operators || []).some((x: Obj) => String(x.username).toLowerCase() === a[1].toLowerCase())) return send(token, chat, 'این نام‌کاربری قبلاً استفاده شده است.'); const id = Math.max(0, ...(db.operators || []).map((x: Obj) => Number(x.id) || 0)) + 1; const password = randomBytes(9).toString('base64url'); db.operators = db.operators || []; db.operators.push({ id, name: a[0], username: a[1], password: hashPassword(password), phone: a[2], role: 'operator', min_advance_hours: 0, bale_chat_id: '' }); await saveDb(db); return send(token, chat, `✅ اپراتور ساخته شد.\nنام: ${a[0]}\nنام‌کاربری: ${a[1]}\nرمز موقت: ${password}\nشناسه: ${id}\nبرای اتصال بله، /id را بفرستد و شناسه را با /setchat ثبت کن.`); }
  if (text.startsWith('/setchat ') && owner) { const a = text.slice(9).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length !== 2 || !/^\d{3,30}$/.test(a[1])) return send(token, chat, 'فرمت: /setchat username|شناسه‌بله'); target.bale_chat_id = a[1]; await saveDb(db); return send(token, chat, `✅ حساب بله برای ${target.name} متصل شد.`); }
  if (text.startsWith('/addservice ') && (owner || canAdmin('services'))) { const a = text.slice(12).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length !== 4 || !a[1] || !/^\d+$/.test(a[2]) || !/^\d+$/.test(a[3]) || Number(a[2]) < 5) return send(token, chat, 'فرمت: /addservice username|عنوان|مدت‌دقیقه|قیمت‌تومان'); db.services = db.services || []; const item = { id: `srv_${Date.now()}`, operator_id: Number(target.id), title: a[1], duration: Number(a[2]), price: Number(a[3]) }; db.services.push(item); await saveDb(db); return send(token, chat, `✅ خدمت برای ${target.name} ثبت شد. شناسه: ${item.id}`); }
  if (text.startsWith('/editservice ') && (owner || canAdmin('services'))) { const a = text.slice(13).split('|').map(x => x.trim()); const item = (db.services || []).find((x: Obj) => String(x.id) === a[0]); if (!item || a.length !== 4 || !a[1] || !/^\d+$/.test(a[2]) || !/^\d+$/.test(a[3]) || Number(a[2]) < 5) return send(token, chat, 'فرمت: /editservice شناسه|عنوان|مدت‌دقیقه|قیمت'); Object.assign(item, { title: a[1], duration: Number(a[2]), price: Number(a[3]) }); await saveDb(db); return send(token, chat, '✅ خدمت ویرایش شد.'); }
  if (text.startsWith('/delservice ') && (owner || canAdmin('services'))) { const id = text.slice(12).trim(); const before = (db.services || []).length; db.services = (db.services || []).filter((x: Obj) => String(x.id) !== id); await saveDb(db); return send(token, chat, before === db.services.length ? 'خدمت پیدا نشد.' : '✅ خدمت حذف شد.'); }
  if (text.startsWith('/addshift ') && (owner || canAdmin('schedule'))) { const a = text.slice(10).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length !== 4 || !/^\d{4}\/\d{2}\/\d{2}$/.test(a[1]) || !/^\d{2}:\d{2}$/.test(a[2]) || !/^\d{2}:\d{2}$/.test(a[3]) || toMins(a[2]) >= toMins(a[3])) return send(token, chat, 'فرمت: /addshift username|تاریخ-شمسی|شروع|پایان'); db.intervals = db.intervals || []; if (db.intervals.some((x: Obj) => Number(x.operator_id) === Number(target.id) && x.date === a[1] && a[2] < x.end_time && a[3] > x.start_time)) return send(token, chat, 'این شیفت با شیفت ثبت‌شده هم‌پوشانی دارد.'); const item = { id: `int_${Date.now()}`, operator_id: Number(target.id), date: a[1], start_time: a[2], end_time: a[3] }; db.intervals.push(item); await saveDb(db); return send(token, chat, `✅ شیفت ${target.name} ثبت شد. شناسه: ${item.id}`); }
  if (text.startsWith('/delshift ') && (owner || canAdmin('schedule'))) { const id = text.slice(10).trim(); const n = (db.intervals || []).length; db.intervals = (db.intervals || []).filter((x: Obj) => String(x.id) !== id); await saveDb(db); return send(token, chat, n === db.intervals.length ? 'شیفت پیدا نشد.' : '✅ شیفت حذف شد.'); }
  if (text.startsWith('/offday ') && (owner || canAdmin('schedule'))) { const a = text.slice(8).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length !== 2 || !/^\d{4}\/\d{2}\/\d{2}$/.test(a[1])) return send(token, chat, 'فرمت: /offday username|تاریخ'); db.off_days = db.off_days || []; if (!db.off_days.some((x: Obj) => Number(x.operator_id) === Number(target.id) && x.date === a[1])) db.off_days.push({ id: `off_${Date.now()}`, operator_id: Number(target.id), date: a[1] }); await saveDb(db); return send(token, chat, `⛔ تعطیلی برای ${target.name} ثبت شد.`); }
  if (text.startsWith('/deloffday ') && (owner || canAdmin('schedule'))) { const a = text.slice(11).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length !== 2) return send(token, chat, 'فرمت: /deloffday username|تاریخ'); const before = (db.off_days || []).length; db.off_days = (db.off_days || []).filter((x: Obj) => !(Number(x.operator_id) === Number(target.id) && x.date === a[1])); await saveDb(db); return send(token, chat, before === db.off_days.length ? 'تعطیلی پیدا نشد.' : '✅ تعطیلی حذف شد.'); }
  if (text.startsWith('/adddiscount ') && owner) { const a = text.slice(13).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length !== 4 || !/^[A-Za-z0-9_-]{3,24}$/.test(a[1]) || !['percent', 'fixed'].includes(a[2]) || !/^\d+$/.test(a[3]) || (a[2] === 'percent' && Number(a[3]) > 100)) return send(token, chat, 'فرمت: /adddiscount username|کد|percent یا fixed|مقدار'); db.discounts = db.discounts || []; if (db.discounts.some((x: Obj) => String(x.code).toUpperCase() === a[1].toUpperCase())) return send(token, chat, 'این کد تخفیف قبلاً ثبت شده است.'); db.discounts.push({ code: a[1].toUpperCase(), operator_id: Number(target.id), type: a[2], value: Number(a[3]), usage_count: 0, active: true }); await saveDb(db); return send(token, chat, '✅ کد تخفیف ثبت شد.'); }
  if (text.startsWith('/deldiscount ') && owner) { const code = text.slice(13).trim().toUpperCase(); const before = (db.discounts || []).length; db.discounts = (db.discounts || []).filter((x: Obj) => String(x.code).toUpperCase() !== code); await saveDb(db); return send(token, chat, before === db.discounts.length ? 'کد تخفیف پیدا نشد.' : '✅ کد تخفیف حذف شد.'); }
  if (text.startsWith('/addwork ') && (owner || canAdmin('portfolio'))) { const a = text.slice(9).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length < 2 || !a[1]) return send(token, chat, 'فرمت: /addwork username|عنوان سپس تصویر را ارسال کن.'); await setSession(chat, { step: 'portfolio_photo', title: a.slice(1).join('|').slice(0, 100), operator_id: Number(target.id) }); return send(token, chat, `حالا تصویر نمونه‌کار ${target.name} را ارسال کن.`); }
  if (text.startsWith('/delwork ') && (owner || canAdmin('portfolio'))) { const id = text.slice(9).trim(); const before = (db.portfolios || []).length; db.portfolios = (db.portfolios || []).filter((x: Obj) => String(x.id) !== id); await saveDb(db); return send(token, chat, before === db.portfolios.length ? 'نمونه‌کار پیدا نشد.' : '✅ نمونه‌کار حذف شد.'); }
  if (text.startsWith('/setprofile ') && owner) { const a = text.slice(12).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); if (!target || a.length < 3) return send(token, chat, 'فرمت: /setprofile username|تلفن|اینستاگرام'); target.phone = a[1]; target.instagram = a[2]; await saveDb(db); return send(token, chat, '✅ پروفایل ویرایش شد.'); }
  if (text.startsWith('/setadvance ') && owner) { const a = text.slice(12).split('|').map(x => x.trim()); const target = managedOperator(a[0] || ''); const hours = Number(a[1]); if (!target || a.length !== 2 || !Number.isInteger(hours) || hours < 0 || hours > 168) return send(token, chat, 'فرمت: /setadvance username|ساعت (۰ تا ۱۶۸)'); target.min_advance_hours = hours; await saveDb(db); return send(token, chat, '✅ حداقل زمان رزرو به‌روزرسانی شد.'); }
  if (text.startsWith('/cancelbooking ') && (owner || canAdmin('bookings'))) {
    const code = text.slice(15).trim().toUpperCase();
    const b = (db.bookings || []).find((x: Obj) => [x.id, x.ref_id].some(v => String(v || '').toUpperCase() === code));
    if (!b) return send(token, chat, 'نوبت پیدا نشد.');
    if (['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())) return send(token, chat, 'این نوبت قبلاً لغو شده است؛ سوابق آن حفظ شده‌اند.');
    const cancelledAt = new Date().toISOString();
    b.status = 'CANCELLED'; b.cancelled_at = cancelledAt; b.cancelled_by = 'owner_bale_command';
    b.refund_status = paid(b) ? 'PENDING_MANUAL_REVIEW' : 'NOT_APPLICABLE';
    b.cancellation_audit = Array.isArray(b.cancellation_audit) ? b.cancellation_audit : [];
    b.cancellation_audit.push({ action: 'booking_cancelled', by: sender, at: cancelledAt, source: 'bale_owner_command' });
    await saveDb(db);
    const barber = (db.operators || []).find((x: Obj) => Number(x.id) === Number(b.operator_id));
    if (barber?.bale_chat_id) { try { await send(token, String(barber.bale_chat_id), '❌ نوبت ' + String(b.customer_name || 'مشتری') + ' لغو شد. کد: ' + String(b.ref_id || b.id)); } catch (error) { console.error('Bale command cancellation notification failed:', error); } }
    const refundNote = paid(b) ? ' مبلغ پرداخت‌شده خودکار برگشت داده نشده و باید جداگانه بررسی و ثبت شود.' : ' برای این نوبت پرداختی ثبت نشده است.';
    return send(token, chat, '✅ نوبت لغو شد و سابقه آن حفظ شد.' + refundNote);
  }
  if (text.startsWith('/confirm ') && owner) { const a = text.slice(9).split('|').map(x => x.trim()); if (a.length !== 2 || a[1].length < 3) return send(token, chat, 'فرمت: /confirm شناسه‌نوبت|کدپرداخت'); const b = (db.bookings || []).find((x: Obj) => String(x.id) === a[0] || String(x.ref_id) === a[0]); if (!b) return send(token, chat, 'نوبت پیدا نشد.'); if (paid(b)) return send(token, chat, 'این نوبت قبلاً پرداخت‌شده ثبت شده است.'); b.payment_status = 'PAID'; b.paid_at = new Date().toISOString(); b.ref_id = a[1]; if (b.discount_applied) { const d = (db.discounts || []).find((x: Obj) => String(x.code).toUpperCase() === String(b.discount_applied).toUpperCase()); if (d) d.usage_count = Number(d.usage_count || 0) + 1; } const target = (db.operators || []).find((x: Obj) => Number(x.id) === Number(b.operator_id)); if (target?.bale_chat_id) await send(token, String(target.bale_chat_id), `🔔 پرداخت نوبت به‌صورت دستی توسط مدیر تأیید شد.\nمشتری: ${b.customer_name}\nتاریخ: ${b.date} | ساعت: ${b.start_time}\nمبلغ: ${toman(b.amount)}\nکد: ${b.ref_id}`); b.notification_status = target?.bale_chat_id ? 'sent' : 'failed'; b.bale_notified_at = target?.bale_chat_id ? new Date().toISOString() : null; await saveDb(db); return send(token, chat, '✅ پرداخت دستی تأیید و اطلاعات ذخیره شد.'); }
  if (text.startsWith('/theme ') && owner) { const theme = text.slice(7).trim(); if (!['light', 'dark'].includes(theme)) return send(token, chat, 'فرمت: /theme light یا /theme dark'); db.current_theme = theme; await saveDb(db); return send(token, chat, '✅ پوسته سایت تغییر کرد.'); }
  if (text.startsWith('/sendtest ') && owner) { const target = managedOperator(text.slice(10).trim()); if (!target?.bale_chat_id) return send(token, chat, 'آرایشگر پیدا نشد یا شناسه بله او متصل نیست.'); await send(token, String(target.bale_chat_id), `🧪 پیام آزمایشی از مدیر کل الف باربر\nحساب: ${target.name}\nاتصال ربات و اعلان‌ها فعال است.`); return send(token, chat, 'درخواست ارسال پیام آزمایشی ثبت شد.'); }
  if (text === '/id' || text === '/myid') return send(token, chat, `شناسه حساب بله شما:\n${sender}\n\nاین شناسه را در بخش پروفایل پرسنلی سایت ثبت کنید.`);
  if (text === '/start book' || text === '/start reserve') {
    await clearSession(chat);
    return showBarberMenu(token, chat, db);
  }
  if (text === '/start connect' || text === '/start reminder') {
    await clearSession(chat);
    if (role !== 'customer') return send(token, chat, menuText(role, op), keyboard(role));
    await setSession(chat, { step: 'customer_link_phone' });
    return send(token, chat, '🌿 سلام! به ربات رسمی سالن پیرایش الف خوش آمدی.\\n\\nاینجا می‌توانی نوبت‌هایت را پیگیری کنی و حتی برای دفعه بعد، بدون ورود به سایت، مستقیم از همین ربات نوبت بگیری. 💈📅\\n\\n🔔 با اتصال شماره، اطلاع‌رسانی‌های مربوط به نوبتت را همین‌جا دریافت می‌کنی تا پیگیری نوبتت راحت‌تر باشد.\\n\\nفقط کافیه دکمه «اشتراک‌گذاری شماره تماس من» رو بزنی و همان شماره‌ای را بفرستی که موقع رزرو در سایت ثبت کردی.\\n\\n🔒 شماره فقط برای شناسایی رزروهای خودت استفاده می‌شود.', {
      keyboard: [[{ text: '📲 اشتراک‌گذاری شماره تماس من', request_contact: true }], [{ text: '📅 نوبت‌دهی با ربات' }], [{ text: 'انصراف' }]],
      resize_keyboard: true,
      one_time_keyboard: true
    });
  }
  if (text.startsWith('/start link_')) {
    const code = text.slice('/start link_'.length).trim();
    if (!/^[a-f0-9]{36}$/.test(code)) return send(token, chat, 'لینک اتصال معتبر نیست یا منقضی شده است. از رسید رزرو سایت دوباره درخواست اتصال بده.');
    const booking = (db.bookings || []).find((b: Obj) => String(b.bale_link_code || '') === code);
    if (!booking || !booking.bale_link_expires_at || new Date(booking.bale_link_expires_at).getTime() < Date.now()) return send(token, chat, 'لینک اتصال منقضی شده است. از رسید رزرو سایت لینک تازه بگیر.');
    if (!paid(booking)) return send(token, chat, 'این رزرو هنوز پرداخت قطعی ندارد.');
    if (booking.customer_chat_id && String(booking.customer_chat_id) !== sender) return send(token, chat, 'این رزرو قبلاً به حساب بله دیگری متصل شده است. برای تغییر اتصال با سالن تماس بگیر.');
    booking.customer_chat_id = sender;
    booking.customer_bale_linked_at = new Date().toISOString();
    delete booking.bale_link_code;
    delete booking.bale_link_expires_at;
    const confirmationMessage = customerConfirmationText(booking, db);
    await saveDb(db);
    await clearSession(chat);
    try {
      await send(token, chat, confirmationMessage, keyboard('customer'));
      booking.customer_bale_notified_at = new Date().toISOString();
      await saveDb(db);
      return NextResponse.json({ ok: true });
    } catch (error) {
      console.error('Customer confirmation on Bale link failed; kept pending for retry:', error);
      return send(token, chat, 'حساب بله به نوبت متصل شد، اما ارسال رسید با مشکل موقت روبه‌رو شد. دستور /start را دوباره بفرست تا پیام تأیید مجدداً ارسال شود.');
    }
  }
  if (text === '/start' || text === '/menu') {
    await clearSession(chat);
    if (role === 'customer') {
      try {
        const resent = await sendPendingCustomerConfirmation(token, chat, sender, db);
        if (resent) return send(token, chat, 'رسید تأیید پرداخت و اطلاعات نوبت دوباره ارسال شد.', keyboard('customer'));
      } catch (error) { console.error('Pending customer confirmation retry failed:', error); }
      await setSession(chat, { step: 'customer_link_phone' });
      return send(token, chat, '🌿 سلام! به ربات رسمی سالن پیرایش الف خوش آمدی.\n\nمی‌دونستی برای دفعه بعد لازم نیست وارد سایت بشی؟ می‌تونی همین‌جا از داخل ربات، آرایشگر و خدماتت رو انتخاب کنی و نوبت بگیری. 💈📅\n\n🔔 با اتصال شماره، اطلاع‌رسانی‌های مربوط به نوبتت رو همین‌جا دریافت می‌کنی و خیالت از بابت پیگیری نوبت راحت‌تره.\n\nفقط کافیه دکمه «اشتراک‌گذاری شماره تماس من» رو بزنی و همون شماره‌ای رو بفرستی که موقع رزرو در سایت ثبت کردی.\n\n🔒 شماره فقط برای تطبیق رزروهای خودت استفاده می‌شه.', { keyboard: [[{ text: '📲 اشتراک‌گذاری شماره تماس من', request_contact: true }], [{ text: '📅 نوبت‌گیری از همین ربات' }], [{ text: 'ادامه بدون اتصال شماره' }]], resize_keyboard: true, one_time_keyboard: true });
    }
    return send(token, chat, menuText(role, op), keyboard(role));
  }
  if (text === '/book' || text === '/reserve' || text === '📅 نوبت‌دهی با ربات' || text === '📅 نوبت‌گیری از همین ربات' || text === 'رزرو نوبت با ربات') return showBarberMenu(token, chat, db);
  if (text === '/mybookings') { const rows = (db.bookings || []).filter((b: Obj) => String(b.customer_chat_id || '') === sender); return send(token, chat, rows.length ? rows.map((b: Obj) => bookingText(b, db)).join('\n\n') : 'نوبتی به حساب بله شما متصل نیست. کد پیگیری را با /status ارسال کن.'); }
  if (text.startsWith('/status ')) { const code = text.slice(8).trim().toUpperCase(); const b = (db.bookings || []).find((x: Obj) => [x.id, x.ref_id].some(v => String(v || '').toUpperCase() === code)); if (!b) return send(token, chat, 'نوبتی با این کد پیدا نشد.'); if (role === 'customer' && String(b.customer_chat_id || '') !== sender) return send(token, chat, '⛔ این نوبت به حساب بله شما متصل نیست.'); if (barber && Number(b.operator_id) !== ownId) return send(token, chat, '⛔ اجازه مشاهده این نوبت را ندارید.'); return send(token, chat, bookingText(b, db), { inline_keyboard: [[{ text: '🔄 بررسی پرداخت', callback_data: `pay:check:${b.id}` }]] }); }
  if (text.startsWith('/cancel ')) {
    const code = text.slice(8).trim().toUpperCase();
    const b = (db.bookings || []).find((item: Obj) => [item.id, item.ref_id].some(v => String(v || '').toUpperCase() === code));
    if (!b) return send(token, chat, 'نوبتی با این کد پیدا نشد.');
    if (role === 'customer' && String(b.customer_chat_id || '') !== sender) return send(token, chat, '⛔ این نوبت به حساب بله شما متصل نیست.');
    if (barber && Number(b.operator_id) !== ownId) return send(token, chat, '⛔ اجازه لغو نوبت آرایشگر دیگر را ندارید.');
    if (['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())) return send(token, chat, 'این نوبت قبلاً لغو شده است؛ سوابق آن حفظ شده‌اند.');
    const cancelledAt = new Date().toISOString();
    b.status = 'CANCELLED';
    b.cancelled_at = cancelledAt;
    b.cancelled_by = role === 'customer' ? 'customer_bale' : barber ? 'barber_bale' : 'owner_bale_command';
    b.refund_status = paid(b) ? 'PENDING_MANUAL_REVIEW' : 'NOT_APPLICABLE';
    b.cancellation_audit = Array.isArray(b.cancellation_audit) ? b.cancellation_audit : [];
    b.cancellation_audit.push({ action: 'booking_cancelled', by: sender, at: cancelledAt, source: 'bale_command', role });
    await saveDb(db);
    const barberAccount = (db.operators || []).find((item: Obj) => Number(item.id) === Number(b.operator_id));
    if (role === 'customer' && barberAccount?.bale_chat_id) {
      try { await send(token, String(barberAccount.bale_chat_id), '❌ مشتری نوبت را لغو کرد. تاریخ: ' + b.date + ' | ساعت: ' + b.start_time + ' | کد: ' + String(b.ref_id || b.id)); }
      catch (error) { console.error('Bale customer cancellation notification failed:', error); }
    }
    const refundNote = paid(b) ? ' بازپرداخت وجه به‌صورت خودکار انجام نشده و باید جداگانه بررسی شود.' : ' پرداختی برای این نوبت ثبت نشده است.';
    return send(token, chat, '✅ نوبت لغو شد و سوابق آن حفظ شد.' + refundNote);
  }
  if (session.step === 'track' && !text.startsWith('/')) { await clearSession(chat); const code = text.trim().toUpperCase(); const b = (db.bookings || []).find((x: Obj) => [x.id, x.ref_id].some(v => String(v || '').toUpperCase() === code)); if (!b) return send(token, chat, 'نوبتی با این کد پیدا نشد.'); if (String(b.customer_chat_id || '') !== sender) return send(token, chat, 'این نوبت به حساب بله شما متصل نیست. برای نوبت‌های سایت، از صفحه پیگیری سایت استفاده کن.'); return send(token, chat, bookingText(b, db), { inline_keyboard: [[{ text: '🔄 بررسی پرداخت', callback_data: `pay:check:${b.id}` }]] }); }
  if (session.step === 'discount' && !text.startsWith('/')) { const code = text.trim().toUpperCase(); const d = (db.discounts || []).find((x: Obj) => String(x.code).toUpperCase() === code && x.active !== false && (!x.operator_id || Number(x.operator_id) === Number(session.operator_id))); if (!d) return send(token, chat, 'کد تخفیف معتبر نیست یا برای این آرایشگر قابل استفاده نیست. کد را دوباره بفرست یا «بدون تخفیف» را انتخاب کن.'); const raw = d.type === 'fixed' ? Number(d.value) : Math.round(Number(session.subtotal) * Number(d.value) / 100); session.discount_code = d.code; session.amount = Math.max(0, Number(session.subtotal) - Math.min(Number(session.subtotal), raw)); session.step = 'date'; await setSession(chat, session); return send(token, chat, `✅ تخفیف اعمال شد: ${d.code}\nمبلغ نهایی: ${toman(session.amount)}\n\nتاریخ را انتخاب کن:`, { inline_keyboard: shamsiDays().map(x => [{ text: x.label, callback_data: `book:date:${x.date}` }]) }); }
  if (session.step === 'contact_or_name' && !text.startsWith('/') && text !== '✍️ ورود دستی اطلاعات') { if (text.length < 3 || text.length > 100) return send(token, chat, 'نام باید بین ۳ تا ۱۰۰ نویسه باشد.'); session.customer_name = text; session.step = 'phone'; await setSession(chat, session); return send(token, chat, 'شماره موبایل را با فرمت 09xxxxxxxxx ارسال کن:', { keyboard: [[{ text: '📲 اشتراک‌گذاری شماره و نام', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true }); }
  if (session.step === 'contact_or_name' && text === '✍️ ورود دستی اطلاعات') { session.step = 'name'; await setSession(chat, session); return send(token, chat, 'نام و نام خانوادگی خود را وارد کن:'); }
  if (session.step === 'name' && !text.startsWith('/')) { if (text.length < 3 || text.length > 100) return send(token, chat, 'نام باید بین ۳ تا ۱۰۰ نویسه باشد.'); session.customer_name = text; session.step = 'phone'; await setSession(chat, session); return send(token, chat, 'شماره موبایل را وارد کن یا دکمه اشتراک‌گذاری را بزن:', { keyboard: [[{ text: '📲 اشتراک‌گذاری شماره و نام', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true }); }
  if (session.step === 'phone' && !text.startsWith('/')) {
    const releaseLock = await acquireReservationLock();
    if (!releaseLock) return send(token, chat, 'یک رزرو دیگر در حال ثبت نهایی است؛ چند لحظه بعد دوباره تلاش کن.');
    try {
      const phone = text.replace(/[\s-]/g, ''); if (!/^09\d{9}$/.test(phone)) return send(token, chat, 'شماره همراه معتبر نیست؛ با 09 و ۱۱ رقم وارد کن.');
      const latest = await getDb(); const services = (latest.services || []).filter((x: Obj) => (session.service_ids || []).includes(String(x.id)) && Number(x.operator_id) === Number(session.operator_id));
      const duration = services.reduce((a: number, x: Obj) => a + Number(x.duration || 30), 0); const amount = Number(session.amount ?? session.subtotal ?? 0);
      if (!services.length || !slotList(latest, Number(session.operator_id), session.date, duration).includes(session.start_time)) { await clearSession(chat); return send(token, chat, 'این ساعت در این فاصله رزرو شده است. لطفاً رزرو را از ابتدا انجام بده.', keyboard('customer')); }
      const barberOp = (latest.operators || []).find((x: Obj) => Number(x.id) === Number(session.operator_id));
      const bookingId = `bale_${Date.now()}_${randomBytes(8).toString('hex')}`; const end = toTime(toMins(session.start_time) + duration);
      const booking: Obj = { id: bookingId, operator_id: Number(session.operator_id), operator_name: barberOp?.name || 'آرایشگر', date: session.date, start_time: session.start_time, end_time: end, duration, customer_name: session.customer_name, customer_phone: phone, customer_chat_id: sender, services: services.map((x: Obj) => x.title), amount, discount_applied: session.discount_code || null, payment_status: 'PENDING_PAYMENT', status: 'PENDING_PAYMENT', notification_status: 'none', created_at: new Date().toISOString(), source: 'bale' };
      latest.bookings = latest.bookings || []; latest.bookings.unshift(booking);
      const apiKey = String(latest.salon_info?.tcart_api_key || process.env.TCART_API_KEY || '').trim();
      if (!apiKey) { await clearSession(chat); return send(token, chat, 'درگاه پرداخت سالن تنظیم نشده است؛ نوبت برای جلوگیری از رزرو بدون پرداخت ثبت نشد. لطفاً با سالن تماس بگیر.'); }
      try {
        const site = String(process.env.NEXT_PUBLIC_SITE_URL || 'https://alef-barber.vercel.app').replace(/\/$/, '');
        const invoice = await createTcartInvoice({ credentials: { apiKey, callbackSecret: String(latest.salon_info?.tcart_callback_secret || process.env.TCART_CALLBACK_SECRET || '') }, amountToman: amount, title: `رزرو سالن الف - ${barberOp?.name || ''}`, externalOrderId: bookingId, buyerRef: phone, returnUrl: `${site}/?payment_status=success&booking_id=${bookingId}`, callbackUrl: `${site}/api/payment`, expiresMinutes: 5 });
        booking.tcart_invoice_id = invoice.invoiceId; booking.ref_id = invoice.trackingCode || bookingId; booking.payment_url = invoice.paymentUrl; await saveDb(latest); await clearSession(chat);
        return send(token, chat, `🧾 پیش‌فاکتور رزرو شما آماده است\n\n💈 ${booking.operator_name}\n📆 ${booking.date} | ⏰ ${booking.start_time} تا ${booking.end_time}\n✂️ ${booking.services.join('، ')}\n💰 مبلغ نهایی: ${toman(amount)}\n🔖 کد پیگیری: ${booking.ref_id}\n\nبرای پرداخت روی لینک زیر بزن. پس از پرداخت، دکمه «بررسی وضعیت پرداخت» را بزن؛ وضعیت از خود درگاه استعلام می‌شود.\n\n💳 ${invoice.paymentUrl}`, { inline_keyboard: [[{ text: '🔄 بررسی وضعیت پرداخت', callback_data: `pay:check:${booking.id}` }], [{ text: '🏠 منوی اصلی', callback_data: 'menu' }]] });
      } catch (e: any) { await clearSession(chat); return send(token, chat, `صدور فاکتور ناموفق بود و نوبت ذخیره نشد.\n${e.message || 'خطای نامشخص'}`); }
    
    } finally { await releaseLock(); }
  }
  if (text.startsWith('/addservice ') && barber) { const a = text.slice(12).split('|').map(x => x.trim()); if (a.length !== 3 || !a[0] || !/^\d+$/.test(a[1]) || !/^\d+$/.test(a[2]) || Number(a[1]) < 5 || Number(a[2]) < 0) return send(token, chat, 'فرمت: /addservice عنوان|مدت‌زمان-دقیقه|قیمت-تومان'); db.services = db.services || []; const item = { id: `srv_${Date.now()}`, operator_id: ownId, title: a[0], duration: Number(a[1]), price: Number(a[2]) }; db.services.push(item); await saveDb(db); return send(token, chat, `✅ خدمت «${item.title}» ثبت شد.`); }
  if (text.startsWith('/editservice ') && barber) { const a = text.slice(13).split('|').map(x => x.trim()); const item = (db.services || []).find((x: Obj) => String(x.id) === a[0] && Number(x.operator_id) === ownId); if (!item || a.length !== 4 || !a[1] || !/^\d+$/.test(a[2]) || !/^\d+$/.test(a[3])) return send(token, chat, 'فرمت: /editservice شناسه|عنوان|مدت‌زمان|قیمت'); Object.assign(item, { title: a[1], duration: Number(a[2]), price: Number(a[3]) }); await saveDb(db); return send(token, chat, '✅ خدمت ویرایش شد.'); }
  if (text.startsWith('/delservice ') && barber) { const id = text.slice(12).trim(); const before = (db.services || []).length; db.services = (db.services || []).filter((x: Obj) => !(String(x.id) === id && Number(x.operator_id) === ownId)); await saveDb(db); return send(token, chat, before === db.services.length ? 'خدمت پیدا نشد.' : '✅ خدمت حذف شد.'); }
  if (text.startsWith('/addshift ') && barber) { const a = text.slice(10).split('|').map(x => x.trim()); if (a.length !== 3 || !/^\d{4}\/\d{2}\/\d{2}$/.test(a[0]) || !/^\d{2}:\d{2}$/.test(a[1]) || !/^\d{2}:\d{2}$/.test(a[2]) || toMins(a[1]) >= toMins(a[2])) return send(token, chat, 'فرمت: /addshift تاریخ-شمسی|ساعت-شروع|ساعت-پایان'); db.intervals = db.intervals || []; if (db.intervals.some((x: Obj) => Number(x.operator_id) === ownId && x.date === a[0] && a[1] < x.end_time && a[2] > x.start_time)) return send(token, chat, 'این شیفت با شیفت ثبت‌شده هم‌پوشانی دارد.'); db.intervals.push({ id: `int_${Date.now()}`, operator_id: ownId, date: a[0], start_time: a[1], end_time: a[2] }); await saveDb(db); return send(token, chat, '✅ شیفت ثبت شد.'); }
  if (text.startsWith('/delshift ') && barber) { const id = text.slice(10).trim(); const n = (db.intervals || []).length; db.intervals = (db.intervals || []).filter((x: Obj) => !(String(x.id) === id && Number(x.operator_id) === ownId)); await saveDb(db); return send(token, chat, n === db.intervals.length ? 'شیفت پیدا نشد.' : '✅ شیفت حذف شد.'); }
  if (text.startsWith('/offday ') && barber) { const date = text.slice(8).trim(); if (!/^\d{4}\/\d{2}\/\d{2}$/.test(date)) return send(token, chat, 'فرمت: /offday 1405/09/21'); db.off_days = db.off_days || []; if (!db.off_days.some((x: Obj) => Number(x.operator_id) === ownId && x.date === date)) db.off_days.push({ id: `off_${Date.now()}`, operator_id: ownId, date }); await saveDb(db); return send(token, chat, `⛔ ${date} به‌عنوان روز تعطیل ثبت شد.`); }
  if (text.startsWith('/deloffday ') && barber) { const date = text.slice(11).trim(); db.off_days = (db.off_days || []).filter((x: Obj) => !(Number(x.operator_id) === ownId && x.date === date)); await saveDb(db); return send(token, chat, 'تعطیلی موردنظر در صورت وجود حذف شد.'); }
  if (text.startsWith('/adddiscount ') && barber) { const a = text.slice(13).split('|').map(x => x.trim()); if (a.length !== 3 || !/^[A-Za-z0-9_-]{3,24}$/.test(a[0]) || !['percent', 'fixed'].includes(a[1]) || !/^\d+$/.test(a[2]) || (a[1] === 'percent' && Number(a[2]) > 100)) return send(token, chat, 'فرمت: /adddiscount کد|percent یا fixed|مقدار'); db.discounts = db.discounts || []; if (db.discounts.some((x: Obj) => String(x.code).toUpperCase() === a[0].toUpperCase())) return send(token, chat, 'این کد تخفیف قبلاً ثبت شده است.'); db.discounts.push({ code: a[0].toUpperCase(), operator_id: ownId, type: a[1], value: Number(a[2]), usage_count: 0, active: true }); await saveDb(db); return send(token, chat, '✅ کد تخفیف ثبت شد.'); }
  if (text.startsWith('/deldiscount ') && barber) { const code = text.slice(13).trim().toUpperCase(); db.discounts = (db.discounts || []).filter((x: Obj) => !(String(x.code).toUpperCase() === code && Number(x.operator_id) === ownId)); await saveDb(db); return send(token, chat, 'کد تخفیف حذف شد (در صورت وجود).'); }
  if (text.startsWith('/addwork ') && barber) { const title = text.slice(9).trim(); if (!title) return send(token, chat, 'فرمت: /addwork عنوان سپس تصویر را ارسال کن.'); await setSession(chat, { step: 'portfolio_photo', title }); return send(token, chat, 'حالا تصویر نمونه‌کار را به‌صورت عکس ارسال کن. حداکثر حجم ذخیره‌سازی ۵ مگابایت است.'); }
  if (text.startsWith('/delwork ') && barber) { const id = text.slice(9).trim(); const n = (db.portfolios || []).length; db.portfolios = (db.portfolios || []).filter((x: Obj) => !(String(x.id) === id && Number(x.operator_id) === ownId)); await saveDb(db); return send(token, chat, n === db.portfolios.length ? 'نمونه‌کار پیدا نشد.' : '✅ نمونه‌کار حذف شد.'); }
  if (text.startsWith('/setprofile ') && barber) { const a = text.slice(12).split('|').map(x => x.trim()); if (a.length < 2) return send(token, chat, 'فرمت: /setprofile شماره‌تلفن|اینستاگرام'); op!.phone = a[0]; op!.instagram = a[1]; await saveDb(db); return send(token, chat, '✅ پروفایل شما به‌روزرسانی شد.'); }
  if (text.startsWith('/changepassword ') && barber) { const a = text.slice(16).split('|'); if (a.length !== 2 || a[1].trim().length < 6 || a[1].trim().length > 100) return send(token, chat, 'فرمت: /changepassword رمزفعلی|رمزجدید (حداقل ۶ نویسه)'); if (!verifyPassword(a[0].trim(), String(op!.password || ''))) return send(token, chat, 'رمز فعلی صحیح نیست.'); op!.password = hashPassword(a[1].trim()); await saveDb(db); return send(token, chat, '✅ رمز عبور حساب سایت شما تغییر کرد.'); }
  if (text.startsWith('/setadvance ') && barber) { const hours = Number(text.slice(12).trim()); if (!Number.isInteger(hours) || hours < 0 || hours > 168) return send(token, chat, 'فرمت: /setadvance تعداد-ساعت (۰ تا ۱۶۸)'); op!.min_advance_hours = hours; await saveDb(db); return send(token, chat, `حداقل زمان رزرو از ${hours} ساعت قبل تنظیم شد.`); }
  if (text.startsWith('/addbarber ') && owner) { const a = text.slice(11).split('|').map(x => x.trim()); if (a.length !== 3 || !a[0] || !/^[a-zA-Z0-9_]{3,30}$/.test(a[1]) || !/^09\d{9}$/.test(a[2])) return send(token, chat, 'فرمت: /addbarber نام|نام‌کاربری|موبایل'); if ((db.operators || []).some((x: Obj) => String(x.username).toLowerCase() === a[1].toLowerCase())) return send(token, chat, 'این نام‌کاربری قبلاً استفاده شده است.'); const id = Math.max(0, ...(db.operators || []).map((x: Obj) => Number(x.id) || 0)) + 1; const password = randomBytes(9).toString('base64url'); db.operators = db.operators || []; db.operators.push({ id, name: a[0], username: a[1], password: hashPassword(password), phone: a[2], role: 'barber', min_advance_hours: 0, bale_chat_id: '' }); await saveDb(db); return send(token, chat, `✅ آرایشگر ساخته شد.\nنام: ${a[0]}\nنام‌کاربری: ${a[1]}\nرمز موقت: ${password}\nشناسه: ${id}\n\nبرای اتصال بله، آرایشگر /id را بفرستد و شناسه در پروفایلش ثبت شود.`); }
  if (text.startsWith('/editbarber ') && owner) { const a = text.slice(12).split('|').map(x => x.trim()); const target = (db.operators || []).find((x: Obj) => String(x.username || '').toLowerCase() === String(a[0] || '').toLowerCase() && !['developer', 'owner'].includes(String(x.role))); if (!target || a.length !== 4 || !a[1] || !/^09\d{9}$/.test(a[2])) return send(token, chat, 'فرمت: /editbarber username|نام|موبایل|اینستاگرام'); target.name = a[1]; target.phone = a[2]; target.instagram = a[3]; await saveDb(db); return send(token, chat, 'اطلاعات آرایشگر ویرایش شد.'); }
  if (text.startsWith('/delbarber ') && owner) { const username = text.slice(11).trim().toLowerCase(); const target = (db.operators || []).find((x: Obj) => String(x.username || '').toLowerCase() === username && !['developer', 'owner'].includes(String(x.role))); if (!target) return send(token, chat, 'آرایشگر پیدا نشد یا قابل حذف نیست.'); db.operators = db.operators.filter((x: Obj) => Number(x.id) !== Number(target.id)); db.services = (db.services || []).filter((x: Obj) => Number(x.operator_id) !== Number(target.id)); db.intervals = (db.intervals || []).filter((x: Obj) => Number(x.operator_id) !== Number(target.id)); db.off_days = (db.off_days || []).filter((x: Obj) => Number(x.operator_id) !== Number(target.id)); db.portfolios = (db.portfolios || []).filter((x: Obj) => Number(x.operator_id) !== Number(target.id)); db.discounts = (db.discounts || []).filter((x: Obj) => Number(x.operator_id) !== Number(target.id)); await saveDb(db); return send(token, chat, `آرایشگر ${target.name} حذف شد. نوبت‌های تاریخی او برای حفظ سوابق باقی ماندند.`); }
  if (text.startsWith('/setrole ') && owner) { const [, username, next] = text.split(/\s+/); const target = (db.operators || []).find((x: Obj) => String(x.username || '').toLowerCase() === String(username || '').toLowerCase()); if (!target || ['developer', 'owner'].includes(String(target.role))) return send(token, chat, 'حساب پیدا نشد یا نقش مدیر کل قابل تغییر نیست.'); if (!['barber', 'operator'].includes(next)) return send(token, chat, 'فرمت: /setrole username barber یا operator'); target.role = next; await saveDb(db); return send(token, chat, `نقش ${target.name} روی ${next === 'operator' ? 'اپراتور' : 'آرایشگر'} تنظیم شد.`); }
  if (text.startsWith('/setinfo ') && owner) { const a = text.slice(9).split('|'); if (a.length < 2) return send(token, chat, 'فرمت: /setinfo phone|مقدار یا address|مقدار یا instagram|مقدار یا map_url|name|welcome_text|welcome_title|arrival_rule|cancellation_rule|install_prompt_text'); const key = a[0].trim(); const allowed = ['name', 'phone', 'address', 'instagram', 'map_url', 'welcome_text', 'welcome_title', 'arrival_rule', 'cancellation_rule', 'install_prompt_text']; if (!allowed.includes(key)) return send(token, chat, 'این فیلد از طریق ربات قابل ویرایش نیست.'); db.salon_info = db.salon_info || {}; db.salon_info[key] = a.slice(1).join('|').trim(); await saveDb(db); return send(token, chat, '✅ اطلاعات سالن ذخیره شد.'); }
  if (text === '/resetbookings CONFIRM' && owner) {
    return send(token, chat, 'برای حفظ سوابق مالی و پیگیری‌ها، پاک‌کردن دسته‌جمعی نوبت‌ها از طریق ربات غیرفعال است. برای مدیریت، هر نوبت را جداگانه لغو کن؛ سوابق حذف نمی‌شوند.');
  }
  if (text === '/help') return action(token, chat, sender, db, role, op, 'help');
  if (text === '/myservices' && barber) return action(token, chat, sender, db, role, op, 'barber:services');
  return send(token, chat, role === 'barber' || role === 'owner' ? 'از دکمه‌های منو استفاده کن؛ مدیریت کامل از داخل همین ربات انجام می‌شود.' : 'این گزینه را از دکمه‌های منو انتخاب کن.', keyboard(role));
}

export async function GET() { return NextResponse.json({ ok: true, service: 'alef-barber-bale-webhook' }); }
async function processWebhook(request: Request) {
  try {
    const expected = String(process.env.BALE_WEBHOOK_SECRET || '').trim();
    if (!expected) return NextResponse.json({ ok: false, error: 'Webhook secret is not configured.' }, { status: 503 });
    const supplied = request.headers.get('x-bot-api-secret-token') || '';
    if (supplied !== expected) return NextResponse.json({ ok: false }, { status: 401 });
    const update: any = await request.json(); const db = await getDb(); const token = tokenFor(db);
    if (!token) return NextResponse.json({ ok: false, error: 'Bot token is not configured.' }, { status: 503 });
    const message = update.message || update.edited_message; const callback = update.callback_query;
    const chatIdRaw = message?.chat?.id ?? callback?.message?.chat?.id; const senderRaw = message?.from?.id ?? callback?.from?.id;
    if (chatIdRaw === undefined || senderRaw === undefined) return NextResponse.json({ ok: true });
    const chat = String(chatIdRaw); const sender = String(senderRaw); const chatType = message?.chat?.type ?? callback?.message?.chat?.type;
    if (chatType && chatType !== 'private') return NextResponse.json({ ok: true });
    const actor = actorFor(db, sender);
    if (callback) { try { await bale(token, 'answerCallbackQuery', { callback_query_id: callback.id }); } catch {} const data = String(callback.data || 'menu'); if (data.startsWith('book:')) await bookingCallback(token, chat, sender, db, data); else await action(token, chat, sender, db, actor.role, actor.operator, data); return NextResponse.json({ ok: true }); }
    if (message?.photo?.length) {
      const session = await getSession(chat);
      if (session.step !== 'portfolio_photo' || !['barber', 'owner', 'admin'].includes(actor.role) || (actor.role === 'barber' && !actor.operator) || (actor.role === 'admin' && !adminPermissions(db, sender).includes('portfolio'))) return NextResponse.json({ ok: true });
      const photo = message.photo[message.photo.length - 1];
      const fileInfo = await bale(token, 'getFile', { file_id: photo.file_id }); const filePath = String(fileInfo?.result?.file_path || '');
      if (!filePath) { await send(token, chat, 'دریافت تصویر از بله انجام نشد.'); return NextResponse.json({ ok: true }); }
      const fileRes = await fetch(`https://tapi.bale.ai/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(20000) });
      if (!fileRes.ok) { await send(token, chat, 'دانلود تصویر ناموفق بود.'); return NextResponse.json({ ok: true }); }
      const bytes = Buffer.from(await fileRes.arrayBuffer());
      if (bytes.length > 5 * 1024 * 1024) { await send(token, chat, 'حجم تصویر بیش از ۵ مگابایت است. تصویر کوچک‌تری ارسال کن.'); return NextResponse.json({ ok: true }); }
      const headerMime = fileRes.headers.get('content-type') || ''; const ext = filePath.split('.').pop()?.toLowerCase(); const mime = /^image\/(jpeg|png|webp)$/.test(headerMime) ? headerMime : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg'; if (!/^image\/(jpeg|png|webp)$/.test(mime)) { await send(token, chat, 'فرمت تصویر پشتیبانی نمی‌شود. JPG، PNG یا WEBP بفرست.'); return NextResponse.json({ ok: true }); }
      const targetOperatorId = actor.role === 'owner' || actor.role === 'admin' ? Number(session.operator_id) : Number(actor.operator?.id); const targetOperator = (db.operators || []).find((x: Obj) => Number(x.id) === targetOperatorId && ['barber', 'operator'].includes(String(x.role || '').toLowerCase())); if (!targetOperatorId || !targetOperator) { await clearSession(chat); await send(token, chat, 'آرایشگر مقصد برای نمونه‌کار پیدا نشد.'); return NextResponse.json({ ok: true }); } db.portfolios = db.portfolios || []; const item = { id: `p_${Date.now()}`, operator_id: targetOperatorId, title: String(session.title || message.caption || 'نمونه‌کار').slice(0, 100), image: `data:${mime};base64,${bytes.toString('base64')}` }; db.portfolios.unshift(item); await saveDb(db); await clearSession(chat); await send(token, chat, '✅ نمونه‌کار ذخیره شد.', keyboard(actor.role)); return NextResponse.json({ ok: true });
    }
    let text = String(message?.text || '').trim();
    const startMatch = text.match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\\s+(.+))?$/i);
    if (startMatch) {
      const payload = String(startMatch[1] || '').trim().toLowerCase();
      await clearSession(chat);
      if (actor.role !== 'customer') {
        await send(token, chat, menuText(actor.role, actor.operator), keyboard(actor.role));
        return NextResponse.json({ ok: true });
      }
      if (payload === 'book' || payload === 'reserve') {
        await showBarberMenu(token, chat, db);
        return NextResponse.json({ ok: true });
      }
      if (payload === 'connect' || payload === 'reminder') {
        await setSession(chat, { step: 'customer_link_phone' });
        await send(token, chat, '🌿 سلام! به ربات رسمی سالن پیرایش الف خوش آمدی.\\n\\nاینجا می‌توانی نوبت‌هایت را پیگیری کنی و برای دفعه بعد، بدون ورود به سایت، مستقیم از همین ربات نوبت بگیری. 💈📅\\n\\n🔔 با اتصال شماره، پیام‌های مربوط به نوبتت را همین‌جا دریافت می‌کنی تا پیگیری آن راحت‌تر باشد.\\n\\nفقط دکمه «اشتراک‌گذاری شماره تماس من» را بزن و همان شماره‌ای را بفرست که هنگام رزرو در سایت ثبت کرده‌ای.\\n\\n🔒 شماره فقط برای شناسایی رزروهای خودت استفاده می‌شود.', { keyboard: [[{ text: '📲 اشتراک‌گذاری شماره تماس من', request_contact: true }], [{ text: '📅 نوبت‌گیری از همین ربات' }]], resize_keyboard: true, one_time_keyboard: true });
        return NextResponse.json({ ok: true });
      }
      await setSession(chat, { step: 'customer_link_phone' });
      await send(token, chat, '🌿 سلام! به ربات رسمی سالن پیرایش الف خوش آمدی.\\n\\nمی‌دانستی برای دفعه بعد لازم نیست وارد سایت شوی؟ می‌توانی همین‌جا از داخل ربات، آرایشگر و خدماتت را انتخاب کنی و نوبت بگیری. 💈📅\\n\\n🔔 با اتصال شماره، اطلاع‌رسانی‌های مربوط به نوبتت را همین‌جا دریافت می‌کنی و پیگیری نوبت برایت راحت‌تر می‌شود.\\n\\nفقط کافی است دکمه «اشتراک‌گذاری شماره تماس من» را بزنی و همان شماره‌ای را بفرستی که موقع رزرو در سایت ثبت کرده‌ای.\\n\\n🔒 شماره فقط برای تطبیق رزروهای خودت استفاده می‌شود.', { keyboard: [[{ text: '📲 اشتراک‌گذاری شماره تماس من', request_contact: true }], [{ text: '📅 نوبت‌گیری از همین ربات' }], [{ text: 'ادامه بدون اتصال شماره' }]], resize_keyboard: true, one_time_keyboard: true });
      return NextResponse.json({ ok: true });
    }
    if (text === '📅 نوبت‌گیری از همین ربات' || text === '📅 نوبت‌دهی با ربات') {
      await clearSession(chat);
      await showBarberMenu(token, chat, db);
      return NextResponse.json({ ok: true });
    }
    if (message?.contact) {
      const session = await getSession(chat);
      const contact = message.contact;
      const ownerId = contact.user_id === undefined ? '' : String(contact.user_id);
      if (session.step !== 'customer_link_phone' && session.step !== 'contact_or_name' && session.step !== 'phone') return NextResponse.json({ ok: true });
      if (ownerId && ownerId !== sender) { await send(token, chat, 'لطفاً فقط شماره تماس خودت را از طریق دکمه اشتراک‌گذاری ارسال کن.'); return NextResponse.json({ ok: true }); }
      const phone = normalizeIranPhone(contact.phone_number);
      if (!/^09\d{9}$/.test(phone)) { await send(token, chat, 'شماره ارسال‌شده معتبر نیست؛ لطفاً شماره را دستی با 09 وارد کن.'); return NextResponse.json({ ok: true }); }
      if (session.step === 'customer_link_phone') {
        db.customer_bale_links = Array.isArray(db.customer_bale_links) ? db.customer_bale_links : [];
        const existingLink = db.customer_bale_links.find((x: Obj) => normalizeIranPhone(x.phone) === phone);
        if (existingLink) { existingLink.chat_id = sender; existingLink.updated_at = new Date().toISOString(); }
        else db.customer_bale_links.push({ phone, chat_id: sender, created_at: new Date().toISOString() });
        const matched = (db.bookings || []).filter((x: Obj) => normalizeIranPhone(x.customer_phone) === phone && !['CANCELLED', 'CANCELED'].includes(String(x.status || '').toUpperCase()));
        for (const booking of matched) booking.customer_chat_id = sender;
        await saveDb(db);
        await clearSession(chat);
        const paidMatches = matched.filter((x: Obj) => paid(x) && !x.customer_bale_notified_at);
        for (const booking of paidMatches) {
          try { await send(token, chat, customerConfirmationText(booking, db), keyboard('customer')); booking.customer_bale_notified_at = new Date().toISOString(); }
          catch (error) { console.error('Bale contact-link confirmation failed:', error); }
        }
        await saveDb(db);
        const messageText = paidMatches.length ? '✅ شماره تماس با موفقیت متصل شد و رسید نوبت پرداخت‌شده برایت ارسال شد. از این پس رسیدها و یادآوری‌های نوبت را همین‌جا دریافت می‌کنی.' : matched.length ? '✅ شماره تماس متصل شد. نوبت‌های در انتظار پرداخت هم به این حساب وصل شدند؛ پس از تأیید پرداخت، رسید به‌صورت خودکار همین‌جا ارسال می‌شود.' : '✅ شماره تماس ثبت و به حساب بله متصل شد. از این پس اگر در سایت با همین شماره نوبت رزرو کنی، رسید و یادآوری‌ها به همین گفت‌وگو ارسال می‌شود.';
        await send(token, chat, messageText, keyboard('customer'));
        return NextResponse.json({ ok: true });
      }
      const sharedName = [contact.first_name, contact.last_name].filter(Boolean).join(' ').trim();
      if (sharedName.length >= 3) session.customer_name = sharedName;
      if (!session.customer_name || session.customer_name.length < 3) { session.step = 'name'; await setSession(chat, session); await send(token, chat, 'شماره دریافت شد. لطفاً نام و نام خانوادگی را وارد کن:'); return NextResponse.json({ ok: true }); }
      session.step = 'phone';
      await setSession(chat, session);
      text = phone;
    }
    if (text === 'ادامه بدون اتصال شماره') { await clearSession(chat); await send(token, chat, menuText(actor.role, actor.operator), keyboard(actor.role)); return NextResponse.json({ ok: true }); }
    if (!text) return NextResponse.json({ ok: true });
    await processText(token, chat, sender, text, db, actor.role, actor.operator, request);
    return NextResponse.json({ ok: true });
  } catch (error: any) {
    console.error('Bale webhook processing failed:', error);
    return NextResponse.json({ ok: false, retry: true }, { status: 503 });
  }
}

export async function POST(request: Request) {
  let release: (() => Promise<void>) | null = null;
  try {
    const update = await request.clone().json().catch(() => null);
    const updateId = update?.update_id === undefined || update?.update_id === null ? '' : String(update.update_id);
    if (!updateId) return processWebhook(request);

    const gate = await claimWebhookUpdate(updateId);
    if (gate.status === 'done') return NextResponse.json({ ok: true, duplicate: true });
    if (gate.status === 'busy') return NextResponse.json({ ok: false, retry: true }, { status: 503 });

    release = gate.release;
    const response = await processWebhook(request);
    if (response.ok) await gate.complete();
    else await gate.release();
    release = null;
    return response;
  } catch (error) {
    if (release) await release();
    console.error('Bale webhook update gate failed:', error);
    return NextResponse.json({ ok: false, retry: true }, { status: 503 });
  }
}
