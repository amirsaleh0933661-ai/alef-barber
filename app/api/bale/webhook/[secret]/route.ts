import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';

export const runtime = 'nodejs';

const DB_KEY = 'alef_barber_db';
const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl = process.env.STORAGE_URL || process.env.REDIS_URL || process.env.KV_URL;
let redisClient: Redis | null = null;

type Role = 'owner' | 'admin' | 'operator' | 'customer';
type AnyRecord = Record<string, any>;

function getRedis(): Redis | null {
  if (!redisClient && redisUrl) {
    redisClient = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      connectTimeout: 5000,
      lazyConnect: true
    });
  }
  return redisClient;
}

async function getDb(): Promise<AnyRecord> {
  const client = getRedis();
  if (client) {
    try {
      if (client.status === 'wait') await client.connect();
      const raw = await client.get(DB_KEY);
      if (raw) return normalizeDb(JSON.parse(raw));
    } catch (error) {
      console.error('Bale webhook Redis read failed:', error);
    }
  }

  try {
    if (fs.existsSync(dbPath)) {
      return normalizeDb(JSON.parse(fs.readFileSync(dbPath, 'utf8')));
    }
  } catch (error) {
    console.error('Bale webhook file read failed:', error);
  }
  return normalizeDb({});
}

function normalizeDb(db: AnyRecord): AnyRecord {
  db.bookings = Array.isArray(db.bookings) ? db.bookings : [];
  db.operators = Array.isArray(db.operators) ? db.operators : [];
  db.services = Array.isArray(db.services) ? db.services : [];
  db.portfolios = Array.isArray(db.portfolios) ? db.portfolios : [];
  db.intervals = Array.isArray(db.intervals) ? db.intervals : [];
  db.off_days = Array.isArray(db.off_days) ? db.off_days : [];
  db.discounts = Array.isArray(db.discounts) ? db.discounts : [];
  db.salon_info = db.salon_info || {};
  db.bale_sessions = db.bale_sessions && typeof db.bale_sessions === 'object' ? db.bale_sessions : {};
  return db;
}

async function saveDb(db: AnyRecord): Promise<void> {
  const client = getRedis();
  if (client) {
    try {
      if (client.status === 'wait') await client.connect();
      await client.set(DB_KEY, JSON.stringify(db));
      return;
    } catch (error) {
      console.error('Bale webhook Redis write failed:', error);
      throw new Error('ذخیره اطلاعات در پایگاه داده انجام نشد.');
    }
  }
  try {
    fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');
  } catch (error) {
    console.error('Bale webhook file write failed:', error);
    throw new Error('ذخیره اطلاعات انجام نشد.');
  }
}

function botToken(db: AnyRecord): string {
  return String(process.env.BALE_BOT_TOKEN || db?.salon_info?.bale_bot_token || '').trim();
}

async function baleCall(token: string, method: string, payload: AnyRecord) {
  const response = await fetch(`https://tapi.bale.ai/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result?.ok) throw new Error(result?.description || `Bale API error ${response.status}`);
  return result;
}

async function sendMessage(token: string, chatId: string | number, text: string, keyboard?: AnyRecord) {
  return baleCall(token, 'sendMessage', {
    chat_id: chatId,
    text,
    ...(keyboard ? { reply_markup: keyboard } : {})
  });
}

function inline(rows: AnyRecord[][]) {
  return { inline_keyboard: rows };
}

function mainKeyboard(role: Role) {
  const siteUrl = String(process.env.NEXT_PUBLIC_SITE_URL || 'https://alef-barber.onrender.com');
  if (role === 'owner') return inline([
    [{ text: '📊 داشبورد و گزارش', callback_data: 'stats:all' }, { text: '🗓️ مدیریت نوبت‌ها', callback_data: 'bookings:all' }],
    [{ text: '👥 تیم و پرسنل', callback_data: 'staff' }, { text: '✂️ خدمات سالن', callback_data: 'services:all' }],
    [{ text: '🖼️ گالری نمونه‌کارها', callback_data: 'portfolio:all' }, { text: '🕒 شیفت‌ها', callback_data: 'shifts:all' }],
    [{ text: '🚫 تعطیلی‌ها', callback_data: 'offdays:all' }],
    [{ text: '🎟️ کدهای تخفیف', callback_data: 'discounts:all' }, { text: '⚙️ تنظیمات سالن', callback_data: 'salon:settings' }],
    [{ text: '🛠️ سطح دسترسی', callback_data: 'role_help' }, { text: '🌐 مشاهده سایت', url: siteUrl }]
  ]);
  if (role === 'admin') return inline([
    [{ text: '📊 داشبورد سالن', callback_data: 'stats:all' }, { text: '🗓️ نوبت‌های سالن', callback_data: 'bookings:all' }],
    [{ text: '👥 پرسنل', callback_data: 'staff' }, { text: '✂️ خدمات', callback_data: 'services:all' }],
    [{ text: '🖼️ گالری نمونه‌کارها', callback_data: 'portfolio:all' }, { text: '🕒 شیفت‌ها', callback_data: 'shifts:all' }],
    [{ text: '🚫 تعطیلی‌ها', callback_data: 'offdays:all' }],
    [{ text: '🎟️ تخفیف‌ها', callback_data: 'discounts:all' }, { text: '⚙️ تنظیمات سالن', callback_data: 'salon:settings' }]
  ]);
  if (role === 'operator') return inline([
    [{ text: '🗓️ برنامه و نوبت‌های من', callback_data: 'bookings:mine' }, { text: '📈 عملکرد من', callback_data: 'stats:mine' }],
    [{ text: '✂️ مدیریت خدمات من', callback_data: 'services:mine' }, { text: '🖼️ نمونه‌کارهای من', callback_data: 'portfolio:mine' }],
    [{ text: '🕒 شیفت‌های من', callback_data: 'shifts:mine' }, { text: '🚫 روزهای تعطیل', callback_data: 'offdays:mine' }],
    [{ text: '🎟️ تخفیف‌های من', callback_data: 'discounts:mine' }, { text: '👤 پروفایل من', callback_data: 'profile:mine' }]
  ]);
  return inline([
    [{ text: '📅 رزرو نوبت مرحله‌ای', callback_data: 'book:start' }],
    [{ text: '✂️ خدمات و تعرفه‌ها', callback_data: 'services:public' }, { text: '💈 آرایشگران', callback_data: 'operators:public' }],
    [{ text: '🖼️ دیدن نمونه‌کارها', callback_data: 'portfolio:public' }],
    [{ text: '📋 رزروهای من', callback_data: 'bookings:customer' }],
    [{ text: '🌐 رزرو از سایت', url: siteUrl }]
  ]);
}

function menuWelcome(role: Role, operator?: AnyRecord): string {
  const roleLine = role === 'owner'
    ? '👑 پنل مدیریت کل'
    : role === 'admin'
      ? '🛡️ پنل مدیریت سالن'
      : role === 'operator'
        ? `💈 پنل اختصاصی ${operator?.name || 'آرایشگر'}`
        : 'به سامانه رزرو و خدمات سالن خوش آمدید';
  return `╭━━━━━━━━━━━━━━━━━━━━╮
       ✦ A L E F  B A R B E R ✦
╰━━━━━━━━━━━━━━━━━━━━╯
      سالن پیرایش الف | تجربه‌ای متفاوت

${roleLine}
━━━━━━━━━━━━━━━━━━━━
${role === 'customer'
  ? 'برای رزرو نوبت، ابتدا آرایشگر و خدمات دلخواهتان را انتخاب کنید.'
  : 'ابزارها و گزارش‌های اختصاصی شما در منوی زیر آماده است.'}`;
}

function resolveActor(db: AnyRecord, senderId: string): { role: Role; operator?: AnyRecord } {
  const ownerId = String(process.env.BALE_OWNER_CHAT_ID || '').trim();
  if (ownerId && senderId === ownerId) return { role: 'owner' };
  const operator = (db.operators || []).find((item: AnyRecord) => String(item.bale_chat_id || '').trim() === senderId);
  if (!operator) return { role: 'customer' };
  if (operator.role === 'developer') return { role: 'owner', operator };
  if (operator.role === 'admin') return { role: 'admin', operator };
  return { role: 'operator', operator };
}

function toman(value: unknown): string { return `${Number(value || 0).toLocaleString('fa-IR')} تومان`; }

function digitsEnglish(value: string): string {
  return value
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function timeToMins(value: string): number {
  const [h, m] = String(value || '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN;
}

function minsToTime(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function tehranClock() {
  const parts = new Intl.DateTimeFormat('en-GB-u-ca-persian', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const get = (type: string) => parts.find((x) => x.type === type)?.value || '00';
  return { date: `${get('year')}/${get('month')}/${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}
function todayISO(): string { return tehranClock().date; }

function formatDate(date: string): string { return String(date || '').replace(/-/g, '/'); }

function activeBooking(b: AnyRecord): boolean {
  if (b.status === 'CANCELLED' || b.cancelled_at) return false;
  if (b.payment_status === 'PAID') return true;
  if (b.payment_status === 'PENDING_PAYMENT') {
    const created = new Date(b.created_at || 0).getTime();
    return Number.isFinite(created) && Date.now() - created < 6 * 60 * 1000;
  }
  return false;
}

function totalForServices(services: AnyRecord[]) {
  return services.reduce((acc, service) => ({
    duration: acc.duration + Math.max(0, Number(service.duration || 0)),
    price: acc.price + Math.max(0, Number(service.price || 0))
  }), { duration: 0, price: 0 });
}

function availableSlots(db: AnyRecord, operatorId: number, date: string, duration: number): string[] {
  const isOff = (db.off_days || []).some((d: AnyRecord) =>
    Number(d.operator_id) === operatorId && String(d.date) === date
  );
  if (isOff || duration <= 0) return [];

  const shifts = (db.intervals || []).filter((item: AnyRecord) =>
    Number(item.operator_id) === operatorId && String(item.date) === date
  );
  const bookings = (db.bookings || []).filter((b: AnyRecord) =>
    Number(b.operator_id) === operatorId && String(b.date) === date && activeBooking(b)
  );
  const operator = (db.operators || []).find((o: AnyRecord) => Number(o.id) === operatorId);
  const minAdvanceHours = Math.max(0, Number(operator?.min_advance_hours || 0));
  const clock = tehranClock();
  const slots = new Set<string>();

  for (const shift of shifts) {
    const shiftStart = timeToMins(shift.start_time);
    const shiftEnd = timeToMins(shift.end_time);
    if (!Number.isFinite(shiftStart) || !Number.isFinite(shiftEnd) || shiftEnd <= shiftStart) continue;

    // 15-minute increments keep the booking wizard aligned to real shift boundaries.
    for (let start = shiftStart; start + duration <= shiftEnd; start += 15) {
      const end = start + duration;
      if (date < clock.date || (date === clock.date && start < clock.minutes + minAdvanceHours * 60)) continue;

      const overlaps = bookings.some((b: AnyRecord) => {
        const bStart = timeToMins(b.start_time);
        const bEnd = timeToMins(b.end_time);
        return Number.isFinite(bStart) && Number.isFinite(bEnd) && start < bEnd && end > bStart;
      });
      if (!overlaps) slots.add(minsToTime(start));
    }
  }
  return [...slots].sort((a, b) => timeToMins(a) - timeToMins(b));
}

function nextSevenJalaliDates(): string[] {
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.now() + i * 24 * 60 * 60 * 1000);
    const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
    const get = (type: string) => parts.find((x) => x.type === type)?.value || '00';
    dates.push(`${get('year')}/${get('month')}/${get('day')}`);
  }
  return dates;
}
function futureDates(db: AnyRecord, operatorId: number): string[] {
  const allowed = new Set(nextSevenJalaliDates());
  const off = new Set((db.off_days || [])
    .filter((d: AnyRecord) => Number(d.operator_id) === operatorId)
    .map((d: AnyRecord) => String(d.date)));
  return [...new Set<string>((db.intervals || [])
    .filter((i: AnyRecord) => Number(i.operator_id) === operatorId && allowed.has(String(i.date)) && !off.has(String(i.date)))
    .map((i: AnyRecord) => String(i.date)))]
    .sort();
}

function formatBookings(bookings: AnyRecord[], operators: AnyRecord[]) {
  if (!bookings.length) return '📭 هنوز نوبتی برای نمایش ثبت نشده است.';
  return '╭━━━ 🗓️ فهرست نوبت‌ها ━━━╮\n\n' + bookings.slice(0, 20).map((b, i) => {
    const op = operators.find((o) => Number(o.id) === Number(b.operator_id));
    const status = b.status === 'CANCELLED' ? '❌ لغوشده' : b.payment_status === 'PAID' ? '✅ پرداخت موفق' : '🕓 در انتظار پرداخت';
    return `🔹 نوبت ${Number(i + 1).toLocaleString('fa-IR')}
👤 ${b.customer_name || 'مشتری'} | 💈 ${op?.name || b.operator_name || 'آرایشگر'}
📆 ${b.date || '-'}  •  ⏰ ${b.start_time || '-'} تا ${b.end_time || '-'}
✂️ ${(b.services || []).join('، ') || '-'}
💳 ${Number(b.amount || 0).toLocaleString('fa-IR')} تومان | ${status}
🔖 ${b.ref_id || b.id || '-'}`;
  }).join('\n\n━━━━━━━━━━━━━━\n\n') + (bookings.length > 20 ? `\n\n۲۰ نوبت از ${bookings.length.toLocaleString('fa-IR')} مورد نمایش داده شد.` : '');
}

function formatStats(bookings: AnyRecord[], label: string) {
  const paid = bookings.filter((b) => b.payment_status === 'PAID' && b.status !== 'CANCELLED' && b.is_test !== true);
  const revenue = paid.reduce((sum, b) => sum + Number(b.amount || 0), 0);
  const pending = bookings.filter((b) => b.payment_status !== 'PAID' && b.status !== 'CANCELLED').length;
  const cancelled = bookings.filter((b) => b.status === 'CANCELLED').length;
  return `╭━━━ 📊 گزارش ${label} ━━━╮

📅 نوبت‌های پرداخت‌شده: ${paid.length.toLocaleString('fa-IR')}
💰 مجموع پرداخت موفق: ${revenue.toLocaleString('fa-IR')} تومان
🕓 در انتظار پرداخت: ${pending.toLocaleString('fa-IR')}
❌ لغوشده: ${cancelled.toLocaleString('fa-IR')}

╰━━━━━━━━━━━━━━━━━━╯`;
}

function bookingSummary(session: AnyRecord, db: AnyRecord): string {
  const operator = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(session.operator_id));
  const services = (db.services || []).filter((s: AnyRecord) => (session.service_ids || []).includes(String(s.id)));
  const total = totalForServices(services);
  return `╭━━━ ✦ پیش‌نمایش رزرو ✦ ━━━╮

💈 آرایشگر: ${operator?.name || '-'}
✂️ خدمات: ${services.map((s: AnyRecord) => s.title).join('، ') || '-'}
⏱ مدت تقریبی: ${total.duration.toLocaleString('fa-IR')} دقیقه
📆 تاریخ: ${formatDate(session.date)}
🕒 ساعت: ${session.start_time}
💰 مبلغ: ${total.price.toLocaleString('fa-IR')} تومان
👤 نام: ${session.customer_name || '-'}
📱 موبایل: ${session.customer_phone || '-'}

لطفاً اطلاعات را بررسی و تأیید کنید.`;
}

async function startBooking(token: string, db: AnyRecord, chatId: string, senderId: string) {
  const operators = (db.operators || []).filter((o: AnyRecord) => !['developer', 'owner', 'admin'].includes(o.role));
  if (!operators.length) return sendMessage(token, chatId, 'در حال حاضر آرایشگری برای رزرو فعال نیست.', mainKeyboard('customer'));
  db.bale_sessions[senderId] = { step: 'operator', service_ids: [], created_at: new Date().toISOString() };
  await saveDb(db);
  const rows = operators.map((o: AnyRecord) => [{ text: `💈 ${o.name}`, callback_data: `book:op:${o.id}` }]);
  rows.push([{ text: '✖️ انصراف', callback_data: 'book:abort' }]);
  return sendMessage(token, chatId, '💈 انتخاب آرایشگر\n\nابتدا آرایشگر موردنظرتان را انتخاب کنید:', inline(rows));
}

async function showServices(token: string, db: AnyRecord, chatId: string, senderId: string) {
  const session = db.bale_sessions[senderId];
  const services = (db.services || []).filter((s: AnyRecord) => Number(s.operator_id) === Number(session?.operator_id));
  if (!services.length) {
    delete db.bale_sessions[senderId];
    await saveDb(db);
    return sendMessage(token, chatId, 'برای این آرایشگر هنوز خدمتی ثبت نشده است.', mainKeyboard('customer'));
  }
  const selected = new Set((session.service_ids || []).map(String));
  const rows = services.map((s: AnyRecord) => [{
    text: `${selected.has(String(s.id)) ? '✅' : '▫️'} ${s.title} · ${Number(s.price || 0).toLocaleString('fa-IR')} ت`,
    callback_data: `book:svc:${s.id}`
  }]);
  rows.push([{ text: '➡️ ادامه انتخاب خدمات', callback_data: 'book:services:done' }]);
  rows.push([{ text: '↩️ تغییر آرایشگر', callback_data: 'book:back:operator' }, { text: '✖️ انصراف', callback_data: 'book:abort' }]);
  return sendMessage(token, chatId, '✂️ انتخاب خدمات\n\nمی‌توانید چند خدمت را انتخاب کنید؛ پس از انتخاب، «ادامه» را بزنید.', inline(rows));
}

async function showDates(token: string, db: AnyRecord, chatId: string, senderId: string) {
  const session = db.bale_sessions[senderId];
  const services = (db.services || []).filter((s: AnyRecord) => (session?.service_ids || []).includes(String(s.id)));
  const total = totalForServices(services);
  if (!session || !services.length || total.duration <= 0) return sendMessage(token, chatId, 'انتخاب خدمات معتبر نیست. لطفاً رزرو را از ابتدا شروع کنید.', mainKeyboard('customer'));
  const dates = futureDates(db, Number(session.operator_id));
  const available = dates.filter((date) => availableSlots(db, Number(session.operator_id), date, total.duration).length > 0);
  if (!available.length) return sendMessage(token, chatId, 'برای این آرایشگر در روزهای ثبت‌شده زمان آزادی پیدا نشد. می‌توانید آرایشگر دیگری انتخاب کنید.', inline([[{ text: '↩️ انتخاب آرایشگر دیگر', callback_data: 'book:back:operator' }], [{ text: 'لغو', callback_data: 'book:abort' }]]));
  const rows = available.map((date) => [{ text: `📅 ${formatDate(date)}`, callback_data: `book:date:${date}` }]);
  rows.push([{ text: '↩️ بازگشت به خدمات', callback_data: 'book:back:services' }]);
  return sendMessage(token, chatId, '📆 انتخاب تاریخ\n\nروزهای دارای ظرفیت نمایش داده شده‌اند:', inline(rows));
}

async function showTimes(token: string, db: AnyRecord, chatId: string, senderId: string, date: string) {
  const session = db.bale_sessions[senderId];
  const services = (db.services || []).filter((s: AnyRecord) => (session?.service_ids || []).includes(String(s.id)));
  const total = totalForServices(services);
  const slots = availableSlots(db, Number(session?.operator_id), date, total.duration);
  if (!slots.length) return sendMessage(token, chatId, 'این تاریخ دیگر زمان آزادی ندارد. تاریخ دیگری انتخاب کنید.', inline([[{ text: '↩️ انتخاب تاریخ دیگر', callback_data: 'book:back:dates' }]]));
  session.date = date;
  await saveDb(db);
  const rows: AnyRecord[][] = [];
  for (let i = 0; i < slots.length; i += 3) {
    rows.push(slots.slice(i, i + 3).map((time) => ({ text: `🕒 ${time}`, callback_data: `book:time:${time.replace(':', '')}` })));
  }
  rows.push([{ text: '↩️ تاریخ‌های دیگر', callback_data: 'book:back:dates' }]);
  return sendMessage(token, chatId, `🕒 **انتخاب ساعت**\n\n${formatDate(date)}\nمدت خدمات: ${total.duration.toLocaleString('fa-IR')} دقیقه`, inline(rows));
}

async function createInvoice(token: string, db: AnyRecord, chatId: string, senderId: string) {
  const session = db.bale_sessions[senderId];
  if (!session || !session.operator_id || !session.date || !session.start_time || !session.customer_name || !session.customer_phone) {
    return sendMessage(token, chatId, 'اطلاعات رزرو کامل نیست. لطفاً دوباره شروع کنید.', mainKeyboard('customer'));
  }

  const services = (db.services || []).filter((s: AnyRecord) => (session.service_ids || []).includes(String(s.id)));
  const total = totalForServices(services);
  const operator = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(session.operator_id));
  if (!operator || !services.length || total.duration <= 0 || total.price <= 0) return sendMessage(token, chatId, 'اطلاعات خدمات یا آرایشگر تغییر کرده است. رزرو را دوباره آغاز کنید.', mainKeyboard('customer'));

  const latestSlots = availableSlots(db, Number(session.operator_id), String(session.date), total.duration);
  if (!latestSlots.includes(String(session.start_time))) {
    return sendMessage(token, chatId, 'متأسفانه این ساعت در همین لحظه رزرو شده است. لطفاً زمان دیگری انتخاب کنید.', inline([[{ text: 'انتخاب ساعت دیگر', callback_data: 'book:back:times' }]]));
  }

  const apiKey = String(db.salon_info?.tcart_api_key || process.env.TCART_API_KEY || '').trim();
  if (!apiKey) return sendMessage(token, chatId, 'درگاه پرداخت تیکارت برای ربات تنظیم نشده است. لطفاً از لینک رزرو سایت استفاده کنید یا با سالن تماس بگیرید.', inline([[{ text: '🌐 ورود به سایت', url: String(process.env.NEXT_PUBLIC_SITE_URL || 'https://alef-barber.onrender.com') }], [{ text: 'منوی اصلی', callback_data: 'menu' }]]));

  const bookingId = `BALE_${Date.now()}_${String(senderId).slice(-5)}`;
  const endTime = minsToTime(timeToMins(session.start_time) + total.duration);
  const booking: AnyRecord = {
    id: bookingId,
    operator_id: Number(operator.id),
    operator_name: operator.name,
    date: session.date,
    start_time: session.start_time,
    end_time: endTime,
    duration: total.duration,
    customer_name: session.customer_name,
    customer_phone: session.customer_phone,
    services: services.map((s: AnyRecord) => s.title),
    amount: total.price,
    payment_status: 'PENDING_PAYMENT',
    notification_status: 'none',
    booking_source: 'BALE_BOT',
    bale_chat_id: senderId,
    created_at: new Date().toISOString()
  };

  db.bookings.unshift(booking);
  await saveDb(db);

  try {
    const baseUrl = String(process.env.NEXT_PUBLIC_SITE_URL || 'https://alef-barber.onrender.com').replace(/\/$/, '');
    const response = await fetch('https://tcartt.com/api/v1/invoices', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'Accept': 'application/json'
      },
      body: JSON.stringify({
        amount_toman: total.price,
        title: `رزرو سالن الف - ${operator.name}`,
        external_order_id: bookingId,
        buyer_ref: session.customer_phone,
        return_url: `${baseUrl}/?payment_status=success&booking_id=${bookingId}`,
        callback_url: `${baseUrl}/api/payment`,
        expires_minutes: 5
      }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data || data.error) throw new Error(data?.error || 'صدور فاکتور ناموفق بود.');

    booking.ref_id = data.tracking_code || '';
    booking.invoice_id = data.invoice_id || '';
    booking.payment_expires_at = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    delete db.bale_sessions[senderId];
    await saveDb(db);

    const cardText = data.card_number_formatted
      ? `\n💳 شماره کارت: ${data.card_number_formatted}\n👤 به نام: ${data.card_holder || '-'}\n🏦 بانک: ${data.bank_name || '-'}`
      : '';
    return sendMessage(token, chatId,
      `✅ درخواست رزرو ثبت شد و فاکتور پرداخت صادر شد.\n\n💈 آرایشگر: ${operator.name}\n📆 ${formatDate(session.date)}\n🕒 ${session.start_time} تا ${endTime}\n💰 مبلغ: ${Number(data.unique_amount_toman || total.price).toLocaleString('fa-IR')} تومان${cardText}\n\n🔖 کد پیگیری: ${data.tracking_code || bookingId}\n⏳ اعتبار پرداخت: ۵ دقیقه\n\nپس از پرداخت موفق، نوبت قطعی می‌شود.`,
      inline([[{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'menu' }]]));
  } catch (error: any) {
    db.bookings = (db.bookings || []).filter((b: AnyRecord) => String(b.id) !== bookingId);
    await saveDb(db);
    console.error('Bale TCart invoice error:', error);
    return sendMessage(token, chatId, `صدور فاکتور انجام نشد: ${String(error?.message || 'خطای ارتباط با درگاه')}\nلطفاً چند لحظه بعد دوباره تلاش کنید.`, mainKeyboard('customer'));
  }
}

function canManageOperator(actor: { role: Role; operator?: AnyRecord }, operatorId: number) {
  return actor.role === 'owner' || actor.role === 'admin' || (actor.role === 'operator' && Number(actor.operator?.id) === Number(operatorId));
}
function managedOperatorId(actor: { role: Role; operator?: AnyRecord }, requested?: number) {
  return actor.role === 'operator' ? Number(actor.operator?.id) : Number(requested || 0);
}
function dateValid(value: string) {
  const match = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(value);
  if (!match) return false;
  const month = Number(match[2]); const day = Number(match[3]);
  const maxDay = month >= 1 && month <= 6 ? 31 : month >= 7 && month <= 11 ? 30 : month === 12 ? 30 : 0;
  return day >= 1 && day <= maxDay;
}
function timeValid(value: string) {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  return !!m && Number(m[1]) < 24 && Number(m[2]) < 60;
}
async function sendPortfolioImage(token: string, chatId: string, item: AnyRecord, operatorName: string) {
  const data = String(item.image || '');
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(data);
  if (!match) return sendMessage(token, chatId, `🖼️ ${item.title || 'نمونه‌کار'}\n💈 ${operatorName}\nتصویر در دیتابیس موجود نیست یا قالب آن پشتیبانی نمی‌شود.`);
  try {
    const bytes = Buffer.from(match[2], 'base64');
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('photo', new Blob([bytes], { type: match[1] }), 'alef-portfolio.' + (match[1].split('/')[1] === 'jpeg' ? 'jpg' : match[1].split('/')[1]));
    form.append('caption', `✦ نمونه‌کار ${item.title || 'آرایشگر'}\n💈 ${operatorName}\nALEF BARBER`);
    const response = await fetch(`https://tapi.bale.ai/bot${token}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
    const result: any = await response.json().catch(() => ({}));
    if (!response.ok || !result?.ok) throw new Error(result?.description || 'ارسال تصویر ناموفق بود');
  } catch (error) {
    console.error('Bale portfolio photo send failed:', error);
    await sendMessage(token, chatId, `🖼️ ${item.title || 'نمونه‌کار'}\n💈 ${operatorName}\nنمایش تصویر در بله ممکن نشد.`);
  }
}
async function uploadPortfolioPhoto(token: string, fileId: string, announcedSize?: number): Promise<string> {
  if (announcedSize && announcedSize > 2_500_000) throw new Error('حجم تصویر باید کمتر از ۲٫۵ مگابایت باشد.');
  const fileResult: any = await baleCall(token, 'getFile', { file_id: fileId });
  const filePath = String(fileResult?.result?.file_path || '');
  if (!filePath || filePath.includes('..')) throw new Error('مسیر تصویر از بله دریافت نشد.');
  const response = await fetch(`https://tapi.bale.ai/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('دریافت تصویر از بله ناموفق بود.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 2_500_000) throw new Error('حجم تصویر باید کمتر از ۲٫۵ مگابایت باشد.');
  const contentType = String(response.headers.get('content-type') || 'image/jpeg').split(';')[0];
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) throw new Error('فقط تصویر JPG، PNG یا WEBP پذیرفته می‌شود.');
  return `data:${contentType};base64,${bytes.toString('base64')}`;
}
function serviceManagementKeyboard(services: AnyRecord[], scope: string) {
  const rows: AnyRecord[][] = [];
  for (const service of services.slice(0, 15)) {
    rows.push([
      { text: `✏️ ${String(service.title || 'خدمت').slice(0, 22)}`, callback_data: `svc:edit:${service.id}` },
      { text: '🗑️ حذف', callback_data: `svc:delete:${service.id}` }
    ]);
  }
  rows.push([{ text: '➕ افزودن خدمت جدید', callback_data: `svc:add:${scope}` }]);
  rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
  return inline(rows);
}
async function processManagementText(token: string, db: AnyRecord, chatId: string, senderId: string, text: string, actor: { role: Role; operator?: AnyRecord }) {
  const session = db.bale_sessions[senderId];
  if (!session?.step || !String(session.step).startsWith('manage_')) return false;
  const ownId = Number(actor.operator?.id);
  const operatorId = Number(session.operator_id || ownId);
  if (session.operator_id && !canManageOperator(actor, operatorId)) {
    delete db.bale_sessions[senderId]; await saveDb(db);
    await sendMessage(token, chatId, '⛔ دسترسی این عملیات برای حساب شما وجود ندارد.'); return true;
  }
  const clean = text.trim();
  const finish = async (message: string, keyboard = mainKeyboard(actor.role)) => {
    delete db.bale_sessions[senderId]; await saveDb(db); await sendMessage(token, chatId, message, keyboard);
  };
  if (session.step === 'manage_service_title') {
    if (clean.length < 2 || clean.length > 50) { await sendMessage(token, chatId, 'عنوان خدمت باید بین ۲ تا ۵۰ نویسه باشد. دوباره بفرستید:'); return true; }
    session.title = clean; session.step = 'manage_service_duration'; await saveDb(db);
    await sendMessage(token, chatId, '⏱️ مدت خدمت را به دقیقه بفرستید (مثلاً ۳۰):'); return true;
  }
  if (session.step === 'manage_service_duration') {
    const n = Number(digitsEnglish(clean)); if (!Number.isInteger(n) || n < 5 || n > 600) { await sendMessage(token, chatId, 'مدت باید عددی بین ۵ تا ۶۰۰ دقیقه باشد.'); return true; }
    session.duration = n; session.step = 'manage_service_price'; await saveDb(db);
    await sendMessage(token, chatId, '💰 قیمت خدمت را به تومان و فقط به‌صورت عدد بفرستید:'); return true;
  }
  if (session.step === 'manage_service_price') {
    const n = Number(digitsEnglish(clean).replace(/[,،٬\s]/g, '')); if (!Number.isSafeInteger(n) || n < 0 || n > 1000000000) { await sendMessage(token, chatId, 'قیمت معتبر نیست. مبلغ را به تومان و به‌صورت عدد ارسال کنید:'); return true; }
    db.services.push({ id: `srv_${Date.now()}`, operator_id: operatorId, title: session.title, duration: session.duration, price: n });
    await finish(`✅ خدمت «${session.title}» ثبت شد.\n⏱ ${session.duration} دقیقه | 💰 ${toman(n)}`, serviceManagementKeyboard(db.services.filter((x: AnyRecord) => Number(x.operator_id) === operatorId), actor.role === 'operator' ? 'mine' : 'all')); return true;
  }
  if (session.step === 'manage_edit_service_title') {
    if (clean !== '-') { if (clean.length < 2 || clean.length > 50) { await sendMessage(token, chatId, 'عنوان معتبر نیست؛ دوباره بفرستید یا برای حفظ مقدار قبلی «-» بفرستید.'); return true; } session.new_title = clean; }
    session.step = 'manage_edit_service_duration'; await saveDb(db); await sendMessage(token, chatId, 'مدت جدید به دقیقه را بفرستید؛ برای حفظ مقدار قبلی «-» را ارسال کنید:'); return true;
  }
  if (session.step === 'manage_edit_service_duration') {
    if (clean !== '-') { const n = Number(digitsEnglish(clean)); if (!Number.isInteger(n) || n < 5 || n > 600) { await sendMessage(token, chatId, 'مدت باید بین ۵ تا ۶۰۰ دقیقه باشد یا «-» بفرستید.'); return true; } session.new_duration = n; }
    session.step = 'manage_edit_service_price'; await saveDb(db); await sendMessage(token, chatId, 'قیمت جدید به تومان را بفرستید؛ برای حفظ قیمت قبلی «-» را ارسال کنید:'); return true;
  }
  if (session.step === 'manage_edit_service_price') {
    if (clean !== '-') { const n = Number(digitsEnglish(clean).replace(/[,،٬\s]/g, '')); if (!Number.isSafeInteger(n) || n < 0 || n > 1000000000) { await sendMessage(token, chatId, 'قیمت معتبر نیست یا «-» بفرستید.'); return true; } session.new_price = n; }
    const service = db.services.find((x: AnyRecord) => String(x.id) === String(session.service_id));
    if (!service || !canManageOperator(actor, Number(service.operator_id))) { await finish('خدمت پیدا نشد یا اجازه ویرایش آن را ندارید.'); return true; }
    if (session.new_title !== undefined) service.title = session.new_title;
    if (session.new_duration !== undefined) service.duration = session.new_duration;
    if (session.new_price !== undefined) service.price = session.new_price;
    const opId = Number(service.operator_id); await finish(`✅ خدمت «${service.title}» ویرایش شد.`, serviceManagementKeyboard(db.services.filter((x: AnyRecord) => Number(x.operator_id) === opId), actor.role === 'operator' ? 'mine' : 'all')); return true;
  }
  if (session.step === 'manage_shift_add') {
    const parts = digitsEnglish(clean).split('|').map((x) => x.trim());
    if (parts.length !== 3 || !dateValid(parts[0]) || !timeValid(parts[1]) || !timeValid(parts[2]) || timeToMins(parts[1]) >= timeToMins(parts[2])) {
      await sendMessage(token, chatId, 'فرمت صحیح:\n1405/09/21|09:00|18:00\nتاریخ شمسی، ساعت شروع و پایان را با | جدا کنید.'); return true;
    }
    if (parts[0] < todayISO()) { await sendMessage(token, chatId, 'برای تاریخ گذشته نمی‌توان شیفت جدید ثبت کرد. تاریخ دیگری بفرستید:'); return true; }
    const start = timeToMins(parts[1]), end = timeToMins(parts[2]);
    const overlap = db.intervals.some((x: AnyRecord) => Number(x.operator_id) === operatorId && String(x.date) === parts[0] && start < timeToMins(x.end_time) && end > timeToMins(x.start_time));
    if (overlap) { await sendMessage(token, chatId, '⛔ این بازه با یکی از شیفت‌های قبلی هم‌پوشانی دارد. بازه دیگری وارد کنید:'); return true; }
    if (db.off_days.some((x: AnyRecord) => Number(x.operator_id) === operatorId && String(x.date) === parts[0])) { await sendMessage(token, chatId, 'این تاریخ برای آرایشگر تعطیل ثبت شده است. ابتدا تعطیلی را از بخش روزهای تعطیل حذف کنید.'); return true; }
    db.intervals.push({ id: `int_${Date.now()}`, operator_id: operatorId, date: parts[0], start_time: parts[1], end_time: parts[2] });
    await finish(`✅ شیفت ثبت شد.\n📅 ${parts[0]} | ${parts[1]} تا ${parts[2]}`, mainKeyboard(actor.role)); return true;
  }
  if (session.step === 'manage_offday_add') {
    const date = digitsEnglish(clean);
    if (!dateValid(date)) { await sendMessage(token, chatId, 'تاریخ را به فرمت شمسی YYYY/MM/DD بفرستید.'); return true; }
    const hasBookings = db.bookings.some((b: AnyRecord) => Number(b.operator_id) === operatorId && String(b.date) === date && activeBooking(b));
    if (hasBookings) { await sendMessage(token, chatId, '⛔ برای این تاریخ نوبت فعال وجود دارد. ابتدا نوبت‌ها را تعیین تکلیف کنید.'); return true; }
    db.off_days = db.off_days.filter((x: AnyRecord) => !(Number(x.operator_id) === operatorId && String(x.date) === date));
    db.off_days.push({ operator_id: operatorId, date });
    await finish(`🚫 روز ${date} به‌عنوان تعطیل ثبت شد.`); return true;
  }
  if (session.step === 'manage_portfolio_title') {
    if (clean.length < 2 || clean.length > 60) { await sendMessage(token, chatId, 'عنوان نمونه‌کار باید بین ۲ تا ۶۰ نویسه باشد.'); return true; }
    session.title = clean; session.step = 'manage_portfolio_photo'; await saveDb(db);
    await sendMessage(token, chatId, '📸 حالا تصویر نمونه‌کار را به‌صورت عکس ارسال کنید.\nحداکثر حجم: ۲٫۵ مگابایت | فرمت: JPG، PNG یا WEBP\nبرای لغو /cancel را بفرستید.'); return true;
  }
  if (session.step === 'manage_staff_add') {
    if (actor.role !== 'owner' && actor.role !== 'admin') { await finish('⛔ دسترسی ندارید.'); return true; }
    const parts = clean.split('|').map((x) => x.trim());
    if (parts.length !== 3 || parts[0].length < 2 || !/^[a-zA-Z0-9_]{3,30}$/.test(parts[1]) || !/^09\d{9}$/.test(digitsEnglish(parts[2]))) { await sendMessage(token, chatId, 'فرمت صحیح:\nنام|username|09123456789'); return true; }
    if (db.operators.some((x: AnyRecord) => String(x.username || '').toLowerCase() === parts[1].toLowerCase())) { await sendMessage(token, chatId, 'این نام کاربری قبلاً ثبت شده است. نام دیگری بفرستید:'); return true; }
    const id = Math.max(0, ...db.operators.map((x: AnyRecord) => Number(x.id) || 0)) + 1;
    const password = Math.random().toString(36).slice(2, 10);
    db.operators.push({ id, name: parts[0], username: parts[1], password, phone: digitsEnglish(parts[2]), instagram: '', min_advance_hours: 0, bale_chat_id: '', role: 'barber' });
    await finish(`✅ آرایشگر اضافه شد.\nنام: ${parts[0]}\nنام کاربری: ${parts[1]}\nرمز موقت: ${password}\nشناسه: ${id}\n\nبرای اتصال بله، آرایشگر /id را بفرستد و شناسه را در پروفایلش ثبت کنید.`); return true;
  }
  if (session.step === 'manage_discount_add') {
    const parts = clean.split('|').map((x) => x.trim());
    if (parts.length !== 3 || !/^[A-Za-z0-9_-]{3,24}$/.test(parts[0]) || !['percent', 'fixed'].includes(parts[1]) || !/^\d+$/.test(digitsEnglish(parts[2]))) { await sendMessage(token, chatId, 'فرمت: CODE|percent یا fixed|مقدار\nمثال: ALEF10|percent|10'); return true; }
    const code = parts[0].toUpperCase(); const value = Number(digitsEnglish(parts[2]));
    if (parts[1] === 'percent' && (value < 1 || value > 100)) { await sendMessage(token, chatId, 'درصد تخفیف باید بین ۱ تا ۱۰۰ باشد.'); return true; }
    db.discounts = db.discounts.filter((x: AnyRecord) => x.code !== code);
    db.discounts.push({ code, type: parts[1], value, operator_id: actor.role === 'operator' ? ownId : null, active: true, usage_count: 0 });
    await finish(`✅ کد تخفیف ${code} ثبت شد.`); return true;
  }
  if (session.step === 'manage_salon_settings') {
    const parts = clean.split('|').map((x) => x.trim());
    if (parts.length !== 6) { await sendMessage(token, chatId, 'فرمت: نام سالن|تلفن|آدرس|اینستاگرام|قانون حضور|قانون کنسلی\nبرای حفظ هر مقدار، به‌جای آن - بگذارید.'); return true; }
    const keys = ['name', 'phone', 'address', 'instagram', 'arrival_rule', 'cancellation_rule'];
    keys.forEach((key, i) => { if (parts[i] !== '-') db.salon_info[key] = parts[i]; });
    await finish('✅ اطلاعات عمومی سالن به‌روزرسانی شد.'); return true;
  }
  if (session.step === 'manage_profile') {
    const parts = clean.split('|').map((x) => x.trim());
    if (parts.length !== 3 || (parts[0] !== '-' && !/^09\d{9}$/.test(digitsEnglish(parts[0]))) || (parts[2] !== '-' && (!/^\d+$/.test(digitsEnglish(parts[2])) || Number(digitsEnglish(parts[2])) > 72))) { await sendMessage(token, chatId, 'فرمت: موبایل|اینستاگرام|حداقل‌ساعت‌رزرو\nبرای حفظ مقدار قبلی «-» بگذارید.'); return true; }
    const op = db.operators.find((x: AnyRecord) => Number(x.id) === ownId);
    if (op) { if (parts[0] !== '-') op.phone = digitsEnglish(parts[0]); if (parts[1] !== '-') op.instagram = parts[1].replace(/^@/, ''); if (parts[2] !== '-') op.min_advance_hours = Number(digitsEnglish(parts[2])); }
    await finish('✅ پروفایل شما به‌روزرسانی شد.'); return true;
  }
  return false;
}

async function handleCallback(token: string, db: AnyRecord, chatId: string, senderId: string, callback: AnyRecord) {
  const actor = resolveActor(db, senderId);
  const data = String(callback.data || '');
  const isManager = actor.role === 'owner' || actor.role === 'admin';
  const ownId = Number(actor.operator?.id);
  try { await baleCall(token, 'answerCallbackQuery', { callback_query_id: callback.id }); } catch {}

  if (data === 'menu') return sendMessage(token, chatId, menuWelcome(actor.role, actor.operator), mainKeyboard(actor.role));
  if (data === 'book:start') return startBooking(token, db, chatId, senderId);
  if (data === 'book:abort') {
    delete db.bale_sessions[senderId];
    await saveDb(db);
    return sendMessage(token, chatId, 'رزرو لغو شد. هر زمان خواستید می‌توانید دوباره شروع کنید.', mainKeyboard(actor.role));
  }
  if (data === 'book:back:operator') return startBooking(token, db, chatId, senderId);
  if (data === 'book:back:services') return showServices(token, db, chatId, senderId);
  if (data === 'book:back:dates') return showDates(token, db, chatId, senderId);
  if (data === 'book:back:times') return showTimes(token, db, chatId, senderId, String(db.bale_sessions[senderId]?.date || ''));

  if (data.startsWith('book:op:')) {
    const operatorId = Number(data.split(':')[2]);
    const operator = (db.operators || []).find((o: AnyRecord) => Number(o.id) === operatorId && o.role !== 'developer');
    if (!operator) return sendMessage(token, chatId, 'آرایشگر موردنظر پیدا نشد.');
    db.bale_sessions[senderId] = { step: 'services', operator_id: operatorId, service_ids: [], created_at: new Date().toISOString() };
    await saveDb(db);
    const works = (db.portfolios || []).filter((p: AnyRecord) => Number(p.operator_id) === operatorId).slice(0, 4);
    if (works.length) {
      await sendMessage(token, chatId, `📸 چند نمونه‌کار از ${operator.name}:`);
      for (const work of works) await sendPortfolioImage(token, chatId, work, operator.name);
    }
    return showServices(token, db, chatId, senderId);
  }
  if (data.startsWith('book:svc:')) {
    const session = db.bale_sessions[senderId];
    if (!session || session.step !== 'services') return sendMessage(token, chatId, 'مرحله رزرو منقضی شده است. /start را بفرستید.');
    const serviceId = data.slice('book:svc:'.length);
    const service = (db.services || []).find((s: AnyRecord) => String(s.id) === serviceId && Number(s.operator_id) === Number(session.operator_id));
    if (!service) return sendMessage(token, chatId, 'این خدمت دیگر در دسترس نیست.');
    const selected = new Set((session.service_ids || []).map(String));
    if (selected.has(serviceId)) selected.delete(serviceId); else selected.add(serviceId);
    session.service_ids = [...selected];
    await saveDb(db);
    return showServices(token, db, chatId, senderId);
  }
  if (data === 'book:services:done') {
    const session = db.bale_sessions[senderId];
    if (!session || !(session.service_ids || []).length) return sendMessage(token, chatId, 'حداقل یک خدمت را انتخاب کنید.');
    session.step = 'date';
    await saveDb(db);
    return showDates(token, db, chatId, senderId);
  }
  if (data.startsWith('book:date:')) {
    const date = data.slice('book:date:'.length);
    const session = db.bale_sessions[senderId];
    if (!session) return sendMessage(token, chatId, 'رزرو منقضی شده است. /start را بفرستید.');
    const services = (db.services || []).filter((s: AnyRecord) => (session.service_ids || []).includes(String(s.id)));
    const duration = totalForServices(services).duration;
    if (!futureDates(db, Number(session.operator_id)).includes(date) || !availableSlots(db, Number(session.operator_id), date, duration).length) {
      return sendMessage(token, chatId, 'این تاریخ دیگر قابل رزرو نیست. تاریخ دیگری انتخاب کنید.', inline([[{ text: 'انتخاب تاریخ', callback_data: 'book:back:dates' }]]));
    }
    return showTimes(token, db, chatId, senderId, date);
  }
  if (data.startsWith('book:time:')) {
    const session = db.bale_sessions[senderId];
    if (!session) return sendMessage(token, chatId, 'رزرو منقضی شده است. /start را بفرستید.');
    const timeDigits = data.slice('book:time:'.length);
    const time = `${timeDigits.slice(0, 2)}:${timeDigits.slice(2, 4)}`;
    const services = (db.services || []).filter((s: AnyRecord) => (session.service_ids || []).includes(String(s.id)));
    const duration = totalForServices(services).duration;
    if (!availableSlots(db, Number(session.operator_id), String(session.date), duration).includes(time)) {
      return sendMessage(token, chatId, 'این ساعت دیگر آزاد نیست. لطفاً ساعت دیگری انتخاب کنید.', inline([[{ text: 'ساعت‌های آزاد', callback_data: 'book:back:times' }]]));
    }
    session.start_time = time;
    session.step = 'name';
    await saveDb(db);
    return sendMessage(token, chatId, '👤 نام و نام خانوادگی خود را ارسال کنید:');
  }
  if (data === 'book:confirm') return createInvoice(token, db, chatId, senderId);

  if (data === 'bookings:customer') {
    const mine = (db.bookings || []).filter((b: AnyRecord) => String(b.bale_chat_id || '') === senderId && b.status !== 'CANCELLED');
    if (!mine.length) return sendMessage(token, chatId, 'رزرو ثبت‌شده‌ای با این حساب بله پیدا نشد.', mainKeyboard(actor.role));
    const rows: AnyRecord[][] = [];
    for (const b of mine.slice(0, 10)) rows.push([{ text: `❌ لغو ${b.date || ''} ${b.start_time || ''} | ${b.ref_id || b.id}`.slice(0, 60), callback_data: `booking:cancel:customer:${b.id}` }]);
    rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
    return sendMessage(token, chatId, formatBookings(mine, db.operators || []), inline(rows));
  }
  if (data === 'stats:all') {
    if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی به گزارش کل سالن ندارید.');
    return sendMessage(token, chatId, formatStats(db.bookings || [], 'کل سالن'), mainKeyboard(actor.role));
  }
  if (data === 'stats:mine') {
    if (actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص آرایشگران است.');
    const mine = (db.bookings || []).filter((b: AnyRecord) => Number(b.operator_id) === ownId);
    return sendMessage(token, chatId, formatStats(mine, 'شخصی'), mainKeyboard(actor.role));
  }
  if (data === 'bookings:all' || data === 'bookings:mine') {
    if (data === 'bookings:all' && !isManager) return sendMessage(token, chatId, '⛔ اجازه مشاهده نوبت‌های کل سالن را ندارید.');
    if (data === 'bookings:mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص آرایشگران است.');
    const list = (db.bookings || [])
      .filter((b: AnyRecord) => data === 'bookings:all' || Number(b.operator_id) === ownId)
      .sort((a: AnyRecord, b: AnyRecord) => String(b.date || '').localeCompare(String(a.date || '')));
    const rows: AnyRecord[][] = list.slice(0, 10).filter((b: AnyRecord) => b.status !== 'CANCELLED').map((b: AnyRecord) => [{ text: `❌ لغو ${b.customer_name || 'مشتری'} | ${b.date || ''} ${b.start_time || ''}`.slice(0, 60), callback_data: `booking:cancel:${b.id}` }]);
    rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
    return sendMessage(token, chatId, formatBookings(list, db.operators || []), inline(rows));
  }
  if (data === 'staff') {
    if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی ندارید.');
    const staff = (db.operators || []).filter((o: AnyRecord) => o.role !== 'developer');
    const text = staff.length ? staff.map((o: AnyRecord, i: number) => `${i + 1}) ${o.name}\nشناسه: ${o.username || o.id}\nنقش: ${o.role === 'admin' ? 'ادمین' : 'آرایشگر'}\nبله: ${o.bale_chat_id ? 'متصل' : 'متصل نیست'}`).join('\n\n') : 'پرسنلی ثبت نشده است.';
    const rows: AnyRecord[][] = staff.filter((o: AnyRecord) => o.role !== 'owner' && o.role !== 'developer').slice(0, 12).map((o: AnyRecord) => [{ text: `🗑️ حذف ${String(o.name).slice(0, 25)}`, callback_data: `staff:delete:${o.id}` }]);
    rows.push([{ text: '➕ افزودن آرایشگر', callback_data: 'staff:add' }]); rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
    return sendMessage(token, chatId, `╭━━━ 👥 تیم سالن ━━━╮\n\n${text}\n\nبرای تغییر نقش از دستور /setrole استفاده کنید.`, inline(rows));
  }
  if (data.startsWith('services:')) {
    const scope = data.split(':')[1];
    if (scope === 'all' && !isManager) return sendMessage(token, chatId, '⛔ دسترسی ندارید.');
    if (!['all', 'mine', 'public'].includes(scope)) return sendMessage(token, chatId, 'درخواست نامعتبر است.');
    if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص آرایشگران است.');
    const services = (db.services || []).filter((s: AnyRecord) => scope !== 'mine' || Number(s.operator_id) === ownId);
    const text = services.length ? services.map((s: AnyRecord, i: number) => {
      const op = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(s.operator_id));
      return `${i + 1}) ${s.title}\n💈 ${op?.name || 'آرایشگر'} | ${Number(s.duration || 0).toLocaleString('fa-IR')} دقیقه\n💰 ${Number(s.price || 0).toLocaleString('fa-IR')} تومان`;
    }).join('\n\n') : 'خدمتی ثبت نشده است.';
    if (scope === 'public') return sendMessage(token, chatId, `╭━━━ ✂️ خدمات سالن ━━━╮\n\n${text}\n\n╰━━━━━━━━━━━━━━━━━━╯`, mainKeyboard(actor.role));
    return sendMessage(token, chatId, `╭━━━ ✂️ خدمات سالن ━━━╮\n\n${text}\n\nبرای ویرایش یا حذف از دکمه‌های زیر استفاده کنید.`, serviceManagementKeyboard(services, scope));
  }
  if (data === 'operators:public') {
    const list = (db.operators || []).filter((o: AnyRecord) => !['developer', 'owner', 'admin'].includes(o.role));
    return sendMessage(token, chatId, list.length ? `╭━━━ 💈 آرایشگران سالن ━━━╮\n\n${list.map((o: AnyRecord, i: number) => `${Number(i + 1).toLocaleString('fa-IR')}. ${o.name}`).join('\n')}\n\n╰━━━━━━━━━━━━━━━━━━╯` : '💈 هنوز آرایشگری ثبت نشده است.', mainKeyboard(actor.role));
  }
  if (['portfolio:mine', 'portfolio:all', 'portfolio:public'].includes(data)) {
    const scope = data.split(':')[1];
    if (scope === 'all' && !isManager) return sendMessage(token, chatId, '⛔ دسترسی ندارید.');
    if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص آرایشگران است.');
    const items = (db.portfolios || []).filter((p: AnyRecord) => scope !== 'mine' || Number(p.operator_id) === ownId);
    if (!items.length) return sendMessage(token, chatId, 'هنوز نمونه‌کاری ثبت نشده است.', scope === 'mine' ? inline([[{ text: '➕ افزودن نمونه‌کار', callback_data: 'portfolio:add' }], [{ text: 'منوی اصلی', callback_data: 'menu' }]]) : mainKeyboard(actor.role));
    for (const item of items.slice(0, 8)) {
      const op = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(item.operator_id));
      if (scope === 'mine' || scope === 'all' || scope === 'public') await sendPortfolioImage(token, chatId, item, op?.name || 'آرایشگر');
    }
    const rows: AnyRecord[][] = [];
    if (scope === 'mine' || scope === 'all') rows.push([{ text: '➕ افزودن نمونه‌کار', callback_data: 'portfolio:add' }]);
    if (scope === 'mine' || scope === 'all') for (const item of items.slice(0, 8)) if (canManageOperator(actor, Number(item.operator_id))) rows.push([{ text: `🗑️ حذف ${String(item.title || 'نمونه‌کار').slice(0, 20)}`, callback_data: `portfolio:delete:${item.id}` }]);
    rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
    return sendMessage(token, chatId, `🖼️ ${items.length.toLocaleString('fa-IR')} نمونه‌کار ثبت شده است.`, inline(rows));
  }
  if (data === 'portfolio:add') {
    if (actor.role === 'operator' && actor.operator) {
      db.bale_sessions[senderId] = { step: 'manage_portfolio_title', operator_id: ownId }; await saveDb(db);
      return sendMessage(token, chatId, 'عنوان نمونه‌کار را ارسال کنید:');
    }
    if (actor.role === 'owner' || actor.role === 'admin') {
      const staff = db.operators.filter((x: AnyRecord) => !['developer','owner','admin'].includes(x.role));
      return sendMessage(token, chatId, 'نمونه‌کار برای کدام آرایشگر ثبت شود؟', inline(staff.map((x: AnyRecord) => [{ text: `💈 ${x.name}`, callback_data: `portfolio:addop:${x.id}` }])));
    }
    return sendMessage(token, chatId, 'دسترسی ندارید.');
  }
  if (data.startsWith('portfolio:addop:')) {
    if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const id = Number(data.slice('portfolio:addop:'.length));
    const target = db.operators.find((x: AnyRecord) => Number(x.id) === id && !['developer','owner','admin'].includes(x.role));
    if (!target) return sendMessage(token, chatId, 'آرایشگر پیدا نشد.');
    db.bale_sessions[senderId] = { step: 'manage_portfolio_title', operator_id: id }; await saveDb(db);
    return sendMessage(token, chatId, `عنوان نمونه‌کار برای ${target.name} را ارسال کنید:`);
  }
  if (data.startsWith('portfolio:delete:')) {
    const id = data.slice('portfolio:delete:'.length); const item = db.portfolios.find((x: AnyRecord) => String(x.id) === id);
    if (!item || !canManageOperator(actor, Number(item.operator_id))) return sendMessage(token, chatId, 'نمونه‌کار پیدا نشد یا اجازه حذف آن را ندارید.');
    db.portfolios = db.portfolios.filter((x: AnyRecord) => String(x.id) !== id); await saveDb(db);
    return sendMessage(token, chatId, '✅ نمونه‌کار حذف شد.', mainKeyboard(actor.role));
  }
  if (data.startsWith('svc:add:')) {
    const scope = data.split(':')[2];
    if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'دسترسی ندارید.');
    if (scope === 'all' && actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    if (scope === 'all' && actor.role !== 'operator') {
      const staff = db.operators.filter((x: AnyRecord) => !['developer','owner','admin'].includes(x.role));
      if (staff.length > 1) return sendMessage(token, chatId, 'خدمت برای کدام آرایشگر ثبت شود؟', inline(staff.map((x: AnyRecord) => [{ text: `💈 ${x.name}`, callback_data: `svc:addop:${x.id}` }])));
      if (!staff.length) return sendMessage(token, chatId, 'ابتدا یک آرایشگر در فهرست پرسنل ثبت کنید.');
      db.bale_sessions[senderId] = { step: 'manage_service_title', operator_id: Number(staff[0].id) };
    } else db.bale_sessions[senderId] = { step: 'manage_service_title', operator_id: ownId };
    await saveDb(db); return sendMessage(token, chatId, '✂️ عنوان خدمت جدید را ارسال کنید:');
  }
  if (data.startsWith('svc:addop:')) {
    if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const id = Number(data.slice('svc:addop:'.length));
    const target = db.operators.find((x: AnyRecord) => Number(x.id) === id && !['developer','owner','admin'].includes(x.role));
    if (!target) return sendMessage(token, chatId, 'آرایشگر پیدا نشد.');
    db.bale_sessions[senderId] = { step: 'manage_service_title', operator_id: id }; await saveDb(db);
    return sendMessage(token, chatId, `✂️ عنوان خدمت جدید برای ${target.name} را ارسال کنید:`);
  }
  if (data.startsWith('svc:edit:')) {
    const id = data.slice('svc:edit:'.length); const service = db.services.find((x: AnyRecord) => String(x.id) === id);
    if (!service || !canManageOperator(actor, Number(service.operator_id))) return sendMessage(token, chatId, 'خدمت پیدا نشد یا اجازه ویرایش ندارید.');
    db.bale_sessions[senderId] = { step: 'manage_edit_service_title', service_id: id, operator_id: Number(service.operator_id) }; await saveDb(db);
    return sendMessage(token, chatId, `ویرایش «${service.title}»
عنوان جدید را بفرستید یا برای حفظ عنوان فعلی «-» ارسال کنید:`);
  }
  if (data.startsWith('svc:delete:')) {
    const id = data.slice('svc:delete:'.length); const service = db.services.find((x: AnyRecord) => String(x.id) === id);
    if (!service || !canManageOperator(actor, Number(service.operator_id))) return sendMessage(token, chatId, 'خدمت پیدا نشد یا اجازه حذف ندارید.');
    db.services = db.services.filter((x: AnyRecord) => String(x.id) !== id); await saveDb(db);
    return sendMessage(token, chatId, `✅ خدمت «${service.title}» حذف شد.`, serviceManagementKeyboard(db.services.filter((x: AnyRecord) => Number(x.operator_id) === Number(service.operator_id)), actor.role === 'operator' ? 'mine' : 'all'));
  }
  if (data.startsWith('shifts:')) {
    const scope = data.split(':')[1]; if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'دسترسی ندارید.');
    if (scope === 'all' && actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const list = db.intervals.filter((x: AnyRecord) => scope !== 'mine' || Number(x.operator_id) === ownId).sort((a: AnyRecord,b: AnyRecord) => String(a.date).localeCompare(String(b.date)));
    const rows: AnyRecord[][] = [];
    for (const item of list.slice(0, 12)) { const op = db.operators.find((x: AnyRecord) => Number(x.id) === Number(item.operator_id)); rows.push([{ text: `🗑️ ${op?.name || ''} ${item.date} ${item.start_time}-${item.end_time}`.slice(0, 60), callback_data: `shift:delete:${item.id}` }]); }
    rows.push([{ text: '➕ افزودن شیفت', callback_data: `shift:add:${scope}` }]); rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
    return sendMessage(token, chatId, list.length ? `🕒 شیفت‌های ثبت‌شده: ${list.length.toLocaleString('fa-IR')}
برای حذف روی هر ردیف بزنید.` : 'هنوز شیفتی ثبت نشده است.', inline(rows));
  }
  if (data.startsWith('shift:add:')) {
    const scope = data.split(':')[2]; if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'دسترسی ندارید.');
    if (scope === 'all' && actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    if (actor.role !== 'operator') {
      const staff = db.operators.filter((x: AnyRecord) => !['developer','owner','admin'].includes(x.role));
      if (staff.length > 1) return sendMessage(token, chatId, 'شیفت برای کدام آرایشگر ثبت شود؟', inline(staff.map((x: AnyRecord) => [{ text: `💈 ${x.name}`, callback_data: `shift:addop:${x.id}` }])));
      if (!staff.length) return sendMessage(token, chatId, 'ابتدا آرایشگر ثبت کنید.');
      db.bale_sessions[senderId] = { step: 'manage_shift_add', operator_id: Number(staff[0].id) };
    } else db.bale_sessions[senderId] = { step: 'manage_shift_add', operator_id: ownId };
    await saveDb(db);
    return sendMessage(token, chatId, 'تاریخ و ساعت را در یک پیام بفرستید:\nYYYY/MM/DD|09:00|18:00\nنمونه: 1405/09/21|09:00|18:00');
  }
  if (data.startsWith('shift:addop:')) {
    if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const id = Number(data.slice('shift:addop:'.length));
    const target = db.operators.find((x: AnyRecord) => Number(x.id) === id && !['developer','owner','admin'].includes(x.role));
    if (!target) return sendMessage(token, chatId, 'آرایشگر پیدا نشد.');
    db.bale_sessions[senderId] = { step: 'manage_shift_add', operator_id: id }; await saveDb(db);
    return sendMessage(token, chatId, `شیفت برای ${target.name} را ارسال کنید:\nYYYY/MM/DD|09:00|18:00`);
  }
  if (data.startsWith('shift:delete:')) {
    const id = data.slice('shift:delete:'.length); const item = db.intervals.find((x: AnyRecord) => String(x.id) === id);
    if (!item || !canManageOperator(actor, Number(item.operator_id))) return sendMessage(token, chatId, 'شیفت پیدا نشد یا اجازه حذف ندارید.');
    db.intervals = db.intervals.filter((x: AnyRecord) => String(x.id) !== id); await saveDb(db); return sendMessage(token, chatId, '✅ شیفت حذف شد.', mainKeyboard(actor.role));
  }
  if (data.startsWith('offdays:')) {
    const scope = data.split(':')[1];
    if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص آرایشگران است.');
    if (scope === 'all' && actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const items = db.off_days.filter((x: AnyRecord) => scope === 'all' || Number(x.operator_id) === ownId);
    const rows: AnyRecord[][] = items.slice(0, 15).map((x: AnyRecord) => { const op = db.operators.find((o: AnyRecord) => Number(o.id) === Number(x.operator_id)); return [{ text: `🗑️ ${op?.name || ''} ${x.date}`.slice(0, 55), callback_data: scope === 'all' ? `offday:deleteall:${x.operator_id}:${x.date}` : `offday:delete:${x.date}` }]; });
    rows.push([{ text: '➕ ثبت روز تعطیل', callback_data: scope === 'all' ? 'offday:add:all' : 'offday:add' }]); rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
    return sendMessage(token, chatId, scope === 'all' ? '🚫 تعطیلی‌های ثبت‌شده کل سالن' : '🚫 روزهای تعطیل شما', inline(rows));
  }
  if (data === 'offday:add' || data === 'offday:add:all') {
    if (actor.role === 'operator') { db.bale_sessions[senderId] = { step: 'manage_offday_add', operator_id: ownId }; await saveDb(db); return sendMessage(token, chatId, 'تاریخ تعطیلی را با فرمت شمسی YYYY/MM/DD بفرستید:'); }
    if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const staff = db.operators.filter((x: AnyRecord) => !['developer','owner','admin'].includes(x.role));
    return sendMessage(token, chatId, 'تعطیلی برای کدام آرایشگر ثبت شود؟', inline(staff.map((x: AnyRecord) => [{ text: `💈 ${x.name}`, callback_data: `offday:addop:${x.id}` }])));
  }
  if (data.startsWith('offday:addop:')) { if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.'); const id = Number(data.slice('offday:addop:'.length)); const target = db.operators.find((x: AnyRecord) => Number(x.id) === id); if (!target || ['developer','owner','admin'].includes(target.role)) return sendMessage(token, chatId, 'آرایشگر پیدا نشد.'); db.bale_sessions[senderId] = { step: 'manage_offday_add', operator_id: id }; await saveDb(db); return sendMessage(token, chatId, `تاریخ تعطیلی برای ${target.name} را به فرمت شمسی YYYY/MM/DD ارسال کنید:`); }
  if (data.startsWith('offday:deleteall:')) { if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.'); const parts = data.split(':'); const id = Number(parts[2]); const date = parts.slice(3).join(':'); db.off_days = db.off_days.filter((x: AnyRecord) => !(Number(x.operator_id) === id && String(x.date) === date)); await saveDb(db); return sendMessage(token, chatId, '✅ روز تعطیل حذف شد.', mainKeyboard(actor.role)); }
  if (data.startsWith('offday:delete:')) { if (actor.role !== 'operator') return sendMessage(token, chatId, 'دسترسی ندارید.'); const date = data.slice('offday:delete:'.length); db.off_days = db.off_days.filter((x: AnyRecord) => !(Number(x.operator_id) === ownId && String(x.date) === date)); await saveDb(db); return sendMessage(token, chatId, `✅ تعطیلی ${date} حذف شد.`, mainKeyboard(actor.role)); }
  if (data.startsWith('discounts:')) {
    const scope = data.split(':')[1]; if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'دسترسی ندارید.'); if (scope === 'all' && actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const items = db.discounts.filter((x: AnyRecord) => scope !== 'mine' || Number(x.operator_id) === ownId);
    const rows = items.slice(0, 12).map((x: AnyRecord) => [{ text: `🗑️ ${x.code} (${x.value}${x.type === 'percent' ? '%' : ' تومان'})`, callback_data: `discount:delete:${x.code}` }]);
    rows.push([{ text: '➕ افزودن کد تخفیف', callback_data: `discount:add:${scope}` }]); rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu' }]);
    return sendMessage(token, chatId, items.length ? '🎟️ کدهای تخفیف\nبرای حذف روی کد بزنید.' : 'کد تخفیفی ثبت نشده است.', inline(rows));
  }
  if (data.startsWith('discount:add:')) { const scope = data.split(':')[2]; if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'دسترسی ندارید.'); if (scope === 'all' && actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.'); db.bale_sessions[senderId] = { step: 'manage_discount_add', operator_id: actor.role === 'operator' ? ownId : 0 }; await saveDb(db); return sendMessage(token, chatId, 'کد، نوع و مقدار را بفرستید:\nCODE|percent یا fixed|مقدار'); }
  if (data.startsWith('discount:delete:')) { const code = data.slice('discount:delete:'.length); const item = db.discounts.find((x: AnyRecord) => x.code === code); if (!item || !canManageOperator(actor, Number(item.operator_id || 0))) return sendMessage(token, chatId, 'کد پیدا نشد یا اجازه حذف ندارید.'); db.discounts = db.discounts.filter((x: AnyRecord) => x.code !== code); await saveDb(db); return sendMessage(token, chatId, `✅ کد ${code} حذف شد.`, mainKeyboard(actor.role)); }
  if (data === 'salon:settings') { if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.'); db.bale_sessions[senderId] = { step: 'manage_salon_settings' }; await saveDb(db); return sendMessage(token, chatId, `⚙️ اطلاعات فعلی سالن
نام: ${db.salon_info.name || '-'}
تلفن: ${db.salon_info.phone || '-'}
آدرس: ${db.salon_info.address || '-'}
اینستاگرام: ${db.salon_info.instagram || '-'}
قانون حضور: ${db.salon_info.arrival_rule || '-'}
قانون کنسلی: ${db.salon_info.cancellation_rule || '-'}

برای ویرایش ارسال کنید:
نام سالن|تلفن|آدرس|اینستاگرام|قانون حضور|قانون کنسلی
برای حفظ هر فیلد «-» بگذارید.`); }
  if (data === 'profile:mine') { if (actor.role !== 'operator') return sendMessage(token, chatId, 'دسترسی ندارید.'); db.bale_sessions[senderId] = { step: 'manage_profile' }; await saveDb(db); return sendMessage(token, chatId, `👤 ویرایش پروفایل
موبایل: ${actor.operator?.phone || '-'}
اینستاگرام: ${actor.operator?.instagram || '-'}
حداقل فاصله رزرو: ${actor.operator?.min_advance_hours ?? 0} ساعت

فرمت: موبایل|اینستاگرام|حداقل‌ساعت
برای حفظ مقدار قبلی «-» بگذارید.`); }
  if (data.startsWith('staff:delete:')) {
    if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.');
    const id = Number(data.slice('staff:delete:'.length)); const target = db.operators.find((x: AnyRecord) => Number(x.id) === id);
    if (!target || ['developer','owner'].includes(target.role) || (target.role === 'admin' && actor.role !== 'owner')) return sendMessage(token, chatId, 'این حساب قابل حذف نیست یا دسترسی کافی ندارید.');
    db.operators = db.operators.filter((x: AnyRecord) => Number(x.id) !== id);
    db.services = db.services.filter((x: AnyRecord) => Number(x.operator_id) !== id);
    db.portfolios = db.portfolios.filter((x: AnyRecord) => Number(x.operator_id) !== id);
    db.intervals = db.intervals.filter((x: AnyRecord) => Number(x.operator_id) !== id);
    db.off_days = db.off_days.filter((x: AnyRecord) => Number(x.operator_id) !== id);
    db.discounts = db.discounts.filter((x: AnyRecord) => Number(x.operator_id) !== id);
    await saveDb(db); return sendMessage(token, chatId, `✅ حساب ${target.name} و اطلاعات وابسته‌اش حذف شد.`, mainKeyboard(actor.role));
  }
  if (data === 'staff:add') { if (actor.role !== 'owner' && actor.role !== 'admin') return sendMessage(token, chatId, 'دسترسی ندارید.'); db.bale_sessions[senderId] = { step: 'manage_staff_add' }; await saveDb(db); return sendMessage(token, chatId, 'اطلاعات آرایشگر جدید را ارسال کنید:\nنام|username|09123456789'); }
  if (data.startsWith('booking:cancel:customer:')) {
    const id = data.slice('booking:cancel:customer:'.length);
    const target = db.bookings.find((b: AnyRecord) => String(b.id) === id && String(b.bale_chat_id || '') === senderId);
    if (!target) return sendMessage(token, chatId, 'این نوبت برای حساب شما پیدا نشد.');
    if (target.payment_status === 'PAID') return sendMessage(token, chatId, 'برای لغو نوبت پرداخت‌شده، لطفاً با سالن تماس بگیرید.');
    db.bookings = db.bookings.filter((b: AnyRecord) => String(b.id) !== id); await saveDb(db);
    return sendMessage(token, chatId, '✅ درخواست رزرو در انتظار پرداخت لغو شد.', mainKeyboard(actor.role));
  }
  if (data.startsWith('booking:cancel:')) {
    const bookingId = data.slice('booking:cancel:'.length);
    if (actor.role !== 'owner' && actor.role !== 'admin' && actor.role !== 'operator') return sendMessage(token, chatId, '⛔ اجازه لغو نوبت را ندارید.');
    const target = (db.bookings || []).find((b: AnyRecord) => String(b.id) === bookingId);
    if (!target) return sendMessage(token, chatId, 'نوبت پیدا نشد.');
    if (actor.role === 'operator' && Number(target.operator_id) !== ownId) return sendMessage(token, chatId, '⛔ فقط نوبت‌های خودتان را می‌توانید لغو کنید.');
    if (target.status === 'CANCELLED') return sendMessage(token, chatId, 'این نوبت قبلاً لغو شده است.');
    db.bookings = (db.bookings || []).filter((b: AnyRecord) => String(b.id) !== bookingId);
    await saveDb(db);
    const operator = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(target.operator_id));
    if (operator?.bale_chat_id) {
      try { await sendMessage(token, String(operator.bale_chat_id), `❌ نوبت لغو شد.\nمشتری: ${target.customer_name || '-'}\nتاریخ: ${target.date || '-'} | ساعت: ${target.start_time || '-'}\nکد: ${target.ref_id || target.id}`); } catch {}
    }
    return sendMessage(token, chatId, `✅ نوبت ${target.ref_id || target.id} لغو شد.`, mainKeyboard(actor.role));
  }
  if (data === 'role_help') {
    if (actor.role !== 'owner') return sendMessage(token, chatId, '⛔ فقط مدیر کل می‌تواند نقش پرسنل را تغییر دهد.');
    return sendMessage(token, chatId, '🛠️ مدیریت سطح دسترسی\n\n/setrole username admin\n/setrole username barber\n\nفقط مدیر کل می‌تواند نقش را تغییر دهد. حساب مدیر کل از این مسیر قابل تغییر نیست.');
  }
  return sendMessage(token, chatId, 'درخواست شناخته نشد. /menu را بفرستید.');
}

export async function POST(
  request: Request,
  context: { params: Promise<{ secret: string }> }
) {
  const expectedSecret = String(process.env.BALE_WEBHOOK_SECRET || '').trim();
  const routeParams = await context.params;
  const suppliedSecret = String(routeParams?.secret || '');
  if (!expectedSecret) return NextResponse.json({ ok: false, error: 'Webhook secret is not configured.' }, { status: 503 });
  if (suppliedSecret.length !== expectedSecret.length || suppliedSecret !== expectedSecret) return NextResponse.json({ ok: false }, { status: 404 });

  try {
    const update = await request.json();
    const db = await getDb();
    const token = botToken(db);
    if (!token) return NextResponse.json({ ok: true, ignored: 'bot token missing' });

    if (update.callback_query) {
      const callback = update.callback_query;
      const senderId = String(callback.from?.id || '');
      const chatId = String(callback.message?.chat?.id || senderId);
      await handleCallback(token, db, chatId, senderId, callback);
      return NextResponse.json({ ok: true });
    }

    const message = update.message;
    const text = String(message?.text || '').trim();
    if (!message) return NextResponse.json({ ok: true });
    const senderId = String(message.from?.id || '');
    const chatId = String(message.chat?.id || senderId);
    const actor = resolveActor(db, senderId);

    const activeSession = db.bale_sessions[senderId];
    if (activeSession?.step === 'manage_portfolio_photo' && Array.isArray(message.photo) && message.photo.length) {
      if (!canManageOperator(actor, Number(activeSession.operator_id)) || (actor.role === 'operator' && Number(activeSession.operator_id) !== Number(actor.operator?.id))) {
        delete db.bale_sessions[senderId]; await saveDb(db); await sendMessage(token, chatId, '⛔ اجازه افزودن نمونه‌کار ندارید.'); return NextResponse.json({ ok: true });
      }
      try {
        const photo = message.photo[message.photo.length - 1];
        const image = await uploadPortfolioPhoto(token, String(photo.file_id || ''), Number(photo.file_size || 0));
        db.portfolios.unshift({ id: `p_${Date.now()}`, operator_id: Number(activeSession.operator_id), title: activeSession.title || 'نمونه‌کار', image });
        delete db.bale_sessions[senderId]; await saveDb(db);
        await sendMessage(token, chatId, `✅ نمونه‌کار «${activeSession.title}» با موفقیت به گالری شما اضافه شد و در سایت هم نمایش داده می‌شود.`, mainKeyboard(actor.role));
      } catch (error: any) { await sendMessage(token, chatId, `آپلود تصویر انجام نشد: ${String(error?.message || 'خطای نامشخص')}
لطفاً تصویر دیگری بفرستید یا /cancel کنید.`); }
      return NextResponse.json({ ok: true });
    }
    if (activeSession?.step?.startsWith('manage_') && text && !text.startsWith('/')) {
      if (await processManagementText(token, db, chatId, senderId, text, actor)) return NextResponse.json({ ok: true });
    }

    if (text === '/id') {
      await sendMessage(token, chatId, `شناسه بله شما:\n${senderId}\n\nاین شناسه را در پروفایل پرسنلی خود در سایت ثبت کنید.`);
      return NextResponse.json({ ok: true });
    }
    if (text === '/start' || text === '/menu') {
      const greeting = actor.role === 'owner' ? '👑 خوش آمدید مدیر کل.' : actor.role === 'admin' ? '🛡️ خوش آمدید ادمین.' : actor.role === 'operator' ? `💈 خوش آمدید ${actor.operator?.name || 'آرایشگر'}.` : 'سلام! به ربات سالن پیرایش الف خوش آمدید.';
      await sendMessage(token, chatId, `${menuWelcome(actor.role, actor.operator)}\n\n${greeting}`, mainKeyboard(actor.role));
      return NextResponse.json({ ok: true });
    }
    if (text === '/cancel') {
      delete db.bale_sessions[senderId];
      await saveDb(db);
      await sendMessage(token, chatId, 'فرآیند جاری لغو شد.', mainKeyboard(actor.role));
      return NextResponse.json({ ok: true });
    }

    const session = db.bale_sessions[senderId];
    if (session?.step === 'name') {
      if (text.length < 2 || text.length > 60 || text.startsWith('/')) {
        await sendMessage(token, chatId, 'نام معتبر نیست. نام و نام خانوادگی را دوباره ارسال کنید:');
        return NextResponse.json({ ok: true });
      }
      session.customer_name = text;
      session.step = 'phone';
      await saveDb(db);
      await sendMessage(token, chatId, '📱 شماره موبایل خود را ارسال کنید:\nنمونه: 09123456789');
      return NextResponse.json({ ok: true });
    }
    if (session?.step === 'phone') {
      const phone = digitsEnglish(text).replace(/[^\d+]/g, '');
      const normalized = phone.startsWith('+98') ? `0${phone.slice(3)}` : phone.startsWith('98') ? `0${phone.slice(2)}` : phone;
      if (!/^09\d{9}$/.test(normalized)) {
        await sendMessage(token, chatId, 'شماره موبایل معتبر نیست. لطفاً با فرمت 09123456789 ارسال کنید:');
        return NextResponse.json({ ok: true });
      }
      session.customer_phone = normalized;
      session.step = 'confirm';
      await saveDb(db);
      await sendMessage(token, chatId, bookingSummary(session, db), inline([
        [{ text: '✅ تأیید و صدور فاکتور', callback_data: 'book:confirm' }],
        [{ text: '↩️ شروع دوباره', callback_data: 'book:abort' }]
      ]));
      return NextResponse.json({ ok: true });
    }

    if (text.startsWith('/setrole')) {
      if (actor.role !== 'owner') {
        await sendMessage(token, chatId, '⛔ فقط مدیر کل اجازه تغییر نقش پرسنل را دارد.');
        return NextResponse.json({ ok: true });
      }
      const [, username, requestedRole] = text.split(/\s+/);
      if (!username || !['admin', 'barber'].includes(requestedRole)) {
        await sendMessage(token, chatId, 'فرمت صحیح:\n/setrole username admin\n/setrole username barber');
        return NextResponse.json({ ok: true });
      }
      const target = (db.operators || []).find((o: AnyRecord) => String(o.username || '').toLowerCase() === username.toLowerCase());
      if (!target || target.role === 'developer') {
        await sendMessage(token, chatId, 'پرسنل پیدا نشد یا امکان تغییر نقش این حساب وجود ندارد.');
        return NextResponse.json({ ok: true });
      }
      target.role = requestedRole;
      await saveDb(db);
      await sendMessage(token, chatId, `✅ نقش ${target.name} به ${requestedRole === 'admin' ? 'ادمین' : 'آرایشگر'} تغییر کرد.`);
      return NextResponse.json({ ok: true });
    }

    if (text.startsWith('/link ')) {
      if (actor.role !== 'owner') { await sendMessage(token, chatId, '⛔ فقط مدیر کل می‌تواند اتصال حساب بله پرسنل را تنظیم کند.'); return NextResponse.json({ ok: true }); }
      const parts = text.split(/\s+/); const username = String(parts[1] || '').toLowerCase(); const baleId = String(parts[2] || '').trim();
      const target = db.operators.find((x: AnyRecord) => String(x.username || '').toLowerCase() === username);
      if (!target || !/^\d{4,30}$/.test(baleId)) { await sendMessage(token, chatId, 'فرمت: /link username chat_id\nشناسه را خود آرایشگر با /id دریافت کند.'); return NextResponse.json({ ok: true }); }
      target.bale_chat_id = baleId; await saveDb(db); await sendMessage(token, chatId, `✅ حساب بله ${target.name} متصل شد.`); return NextResponse.json({ ok: true });
    }
    if (text.startsWith('/booking')) {
      if (actor.role !== 'owner' && actor.role !== 'admin' && actor.role !== 'operator') {
        await sendMessage(token, chatId, 'این دستور مخصوص پرسنل سالن است.');
        return NextResponse.json({ ok: true });
      }
      const id = text.split(/\s+/)[1];
      if (!id) {
        await sendMessage(token, chatId, 'شناسه نوبت را وارد کنید:\n/booking BOOKING_ID');
        return NextResponse.json({ ok: true });
      }
      const target = (db.bookings || []).find((b: AnyRecord) => String(b.id) === id || String(b.ref_id) === id);
      if (!target || (actor.role === 'operator' && Number(target.operator_id) !== Number(actor.operator?.id))) {
        await sendMessage(token, chatId, 'نوبت پیدا نشد یا دسترسی ندارید.');
        return NextResponse.json({ ok: true });
      }
      await sendMessage(token, chatId, `🗓️ جزئیات نوبت\n\n👤 ${target.customer_name || '-'}\n📱 ${target.customer_phone || '-'}\n📆 ${target.date || '-'}\n🕒 ${target.start_time || '-'} تا ${target.end_time || '-'}\n💈 ${target.operator_name || '-'}\n✂️ ${(target.services || []).join('، ')}\n💰 ${Number(target.amount || 0).toLocaleString('fa-IR')} تومان\nوضعیت: ${target.payment_status || '-'}${target.status === 'CANCELLED' ? '\n❌ لغوشده' : ''}`,
        target.status === 'CANCELLED' ? mainKeyboard(actor.role) : inline([[{ text: '❌ لغو نوبت', callback_data: `booking:cancel:${target.id}` }], [{ text: 'بازگشت', callback_data: 'menu' }]]));
      return NextResponse.json({ ok: true });
    }

    if (text === '/help') {
      await sendMessage(token, chatId, 'راهنمای ALEF BARBER\n\n/start یا /menu — منوی اصلی\n/id — شناسه بله\n/cancel — لغو عملیات جاری\n/booking ID — جزئیات نوبت\n/setrole username admin|barber — تغییر نقش (فقط مدیر کل)\n/link username chat_id — اتصال بله پرسنل (مدیر کل)\n\nاز منو می‌توانید خدمات، شیفت‌ها، تعطیلی‌ها، نمونه‌کارها، تخفیف‌ها و پروفایل را مدیریت کنید.');
      return NextResponse.json({ ok: true });
    }

    await sendMessage(token, chatId, 'برای مشاهده امکانات، /menu را بفرستید.');
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Bale webhook processing failed:', error);
    return NextResponse.json({ ok: false, error: 'Webhook processing failed.' }, { status: 500 });
  }
}
