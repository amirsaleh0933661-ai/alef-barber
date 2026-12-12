import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';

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
    [{ text: '🖼️ نمونه‌کارها', callback_data: 'portfolio:all' }, { text: '🛠️ سطح دسترسی', callback_data: 'role_help' }]
  ]);
  if (role === 'admin') return inline([
    [{ text: '📊 داشبورد سالن', callback_data: 'stats:all' }, { text: '🗓️ نوبت‌های سالن', callback_data: 'bookings:all' }],
    [{ text: '👥 پرسنل', callback_data: 'staff' }, { text: '✂️ خدمات', callback_data: 'services:all' }],
    [{ text: '🖼️ نمونه‌کارها', callback_data: 'portfolio:all' }]
  ]);
  if (role === 'operator') return inline([
    [{ text: '🗓️ برنامه من', callback_data: 'bookings:mine' }, { text: '📈 عملکرد من', callback_data: 'stats:mine' }],
    [{ text: '✂️ خدمات من', callback_data: 'services:mine' }, { text: '🖼️ نمونه‌کارهای من', callback_data: 'portfolio:mine' }]
  ]);
  return inline([
    [{ text: '📅 رزرو نوبت مرحله‌ای', callback_data: 'book:start' }],
    [{ text: '✂️ خدمات و تعرفه‌ها', callback_data: 'services:public' }, { text: '💈 آرایشگران', callback_data: 'operators:public' }],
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

function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDate(date: string): string {
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat('fa-IR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(parsed);
}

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
  const now = Date.now();
  const slots = new Set<string>();

  for (const shift of shifts) {
    const shiftStart = timeToMins(shift.start_time);
    const shiftEnd = timeToMins(shift.end_time);
    if (!Number.isFinite(shiftStart) || !Number.isFinite(shiftEnd) || shiftEnd <= shiftStart) continue;

    // 15-minute increments keep the booking wizard aligned to real shift boundaries.
    for (let start = shiftStart; start + duration <= shiftEnd; start += 15) {
      const end = start + duration;
      const startDate = new Date(`${date}T${minsToTime(start)}:00`);
      if (startDate.getTime() < now + minAdvanceHours * 60 * 60 * 1000) continue;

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

function futureDates(db: AnyRecord, operatorId: number): string[] {
  const today = todayISO();
  const off = new Set((db.off_days || [])
    .filter((d: AnyRecord) => Number(d.operator_id) === operatorId)
    .map((d: AnyRecord) => String(d.date)));
  return [...new Set<string>((db.intervals || [])
    .filter((i: AnyRecord) => Number(i.operator_id) === operatorId && String(i.date) >= today && !off.has(String(i.date)))
    .map((i: AnyRecord) => String(i.date)))]
    .sort()
    .slice(0, 14);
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
  const operators = (db.operators || []).filter((o: AnyRecord) => o.role !== 'developer');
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
    return sendMessage(token, chatId, formatBookings(list, db.operators || []), mainKeyboard(actor.role));
  }
  if (data === 'staff') {
    if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی ندارید.');
    const staff = (db.operators || []).filter((o: AnyRecord) => o.role !== 'developer');
    const text = staff.length ? staff.map((o: AnyRecord, i: number) => `${i + 1}) ${o.name}\nشناسه: ${o.username || o.id}\nنقش: ${o.role === 'admin' ? 'ادمین' : 'آرایشگر'}\nبله: ${o.bale_chat_id ? 'متصل' : 'متصل نیست'}`).join('\n\n') : 'پرسنلی ثبت نشده است.';
    return sendMessage(token, chatId, `╭━━━ 👥 تیم سالن ━━━╮\n\n${text}\n\nبرای تغییر نقش از دستور /setrole استفاده کنید.`, mainKeyboard(actor.role));
  }
  if (data.startsWith('services:')) {
    const scope = data.split(':')[1];
    if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص آرایشگران است.');
    const services = (db.services || []).filter((s: AnyRecord) => scope !== 'mine' || Number(s.operator_id) === ownId);
    const text = services.length ? services.map((s: AnyRecord, i: number) => {
      const op = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(s.operator_id));
      return `${i + 1}) ${s.title}\n💈 ${op?.name || 'آرایشگر'} | ${Number(s.duration || 0).toLocaleString('fa-IR')} دقیقه\n💰 ${Number(s.price || 0).toLocaleString('fa-IR')} تومان`;
    }).join('\n\n') : 'خدمتی ثبت نشده است.';
    return sendMessage(token, chatId, `╭━━━ ✂️ خدمات سالن ━━━╮\n\n${text}\n\n╰━━━━━━━━━━━━━━━━━━╯`, mainKeyboard(actor.role));
  }
  if (data === 'operators:public') {
    const list = (db.operators || []).filter((o: AnyRecord) => o.role !== 'developer');
    return sendMessage(token, chatId, list.length ? `╭━━━ 💈 آرایشگران سالن ━━━╮\n\n${list.map((o: AnyRecord, i: number) => `${Number(i + 1).toLocaleString('fa-IR')}. ${o.name}`).join('\n')}\n\n╰━━━━━━━━━━━━━━━━━━╯` : '💈 هنوز آرایشگری ثبت نشده است.', mainKeyboard(actor.role));
  }
  if (data.startsWith('portfolio:')) {
    const scope = data.split(':')[1];
    if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص آرایشگران است.');
    const items = (db.portfolios || []).filter((p: AnyRecord) => scope !== 'mine' || Number(p.operator_id) === ownId);
    const text = items.length ? items.slice(0, 30).map((p: AnyRecord, i: number) => {
      const op = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(p.operator_id));
      return `${i + 1}. ${p.title || 'نمونه‌کار'} — ${op?.name || 'آرایشگر'}`;
    }).join('\n') : 'هنوز نمونه‌کاری ثبت نشده است.';
    return sendMessage(token, chatId, `🖼️ نمونه‌کارهای سالن\n\n${text}`, mainKeyboard(actor.role));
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
      await sendMessage(token, chatId, 'راهنمای ربات ALEF BARBER\n\n/start یا /menu — منوی اصلی\n/id — شناسه بله\n/cancel — لغو فرآیند رزرو\n/booking ID — جزئیات نوبت (پرسنل)\n/setrole username admin|barber — تغییر نقش (فقط مدیر کل)');
      return NextResponse.json({ ok: true });
    }

    await sendMessage(token, chatId, 'برای مشاهده امکانات، /menu را بفرستید.');
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Bale webhook processing failed:', error);
    return NextResponse.json({ ok: false, error: 'Webhook processing failed.' }, { status: 500 });
  }
}
