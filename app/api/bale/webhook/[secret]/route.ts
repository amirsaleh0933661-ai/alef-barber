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
    redisClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000, lazyConnect: true });
  }
  return redisClient;
}

async function getDb(): Promise<AnyRecord> {
  const client = getRedis();
  if (client) {
    try {
      if (client.status === 'wait') await client.connect();
      const raw = await client.get(DB_KEY);
      if (raw) return JSON.parse(raw);
    } catch (error) {
      console.error('Bale webhook Redis read failed:', error);
    }
  }
  try {
    if (fs.existsSync(dbPath)) return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (error) {
    console.error('Bale webhook file read failed:', error);
  }
  return { bookings: [], operators: [], services: [], salon_info: {} };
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
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');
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

function mainKeyboard(role: Role) {
  // Premium compact layout: two actions per row, with the same callback IDs.
  const siteUrl = String(process.env.NEXT_PUBLIC_SITE_URL || 'https://alef-barber.onrender.com');
  const rows: AnyRecord[][] = [];

  if (role === 'owner') {
    rows.push(
      [{ text: '📈 گزارش عملکرد', callback_data: 'stats:all' }, { text: '🗓️ مدیریت نوبت‌ها', callback_data: 'bookings:all' }],
      [{ text: '👥 تیم و پرسنل', callback_data: 'staff' }, { text: '✂️ کاتالوگ خدمات', callback_data: 'services:all' }],
      [{ text: '🛠️ تنظیم نقش‌ها', callback_data: 'role_help' }, { text: '🏠 صفحه اصلی', callback_data: 'menu' }]
    );
  } else if (role === 'admin') {
    rows.push(
      [{ text: '📈 گزارش سالن', callback_data: 'stats:all' }, { text: '🗓️ نوبت‌های سالن', callback_data: 'bookings:all' }],
      [{ text: '👥 اعضای تیم', callback_data: 'staff' }, { text: '✂️ خدمات سالن', callback_data: 'services:all' }],
      [{ text: '🏠 صفحه اصلی', callback_data: 'menu' }]
    );
  } else if (role === 'operator') {
    rows.push(
      [{ text: '🗓️ برنامه نوبت‌های من', callback_data: 'bookings:mine' }, { text: '📈 عملکرد من', callback_data: 'stats:mine' }],
      [{ text: '✂️ خدمات من', callback_data: 'services:mine' }, { text: '🏠 صفحه اصلی', callback_data: 'menu' }]
    );
  } else {
    rows.push(
      [{ text: '📅 رزرو نوبت آنلاین', url: siteUrl }],
      [{ text: '✂️ خدمات و تعرفه‌ها', callback_data: 'services:public' }, { text: '💈 انتخاب آرایشگر', callback_data: 'operators:public' }]
    );
  }
  return { inline_keyboard: rows };
}

function menuWelcome(role: Role, operator?: AnyRecord): string {
  const top = '╭━━━━━━━━━━━━━━━━━━╮';
  const bottom = '╰━━━━━━━━━━━━━━━━━━╯';
  const title = '✦  A L E F   B A R B E R  ✦';
  const subtitle = 'سالن پیرایش الف  |  تجربه‌ای متفاوت';
  const roleLine = role === 'owner'
    ? '👑 پنل مدیریت کل'
    : role === 'admin'
      ? '🛡️ پنل مدیریت سالن'
      : role === 'operator'
        ? `💈 پنل اختصاصی ${operator?.name || 'آرایشگر'}`
        : 'به سامانه رزرو و خدمات سالن خوش آمدید';
  const hint = role === 'customer'
    ? 'برای مشاهده خدمات یا رزرو نوبت، یکی از گزینه‌ها را انتخاب کنید.'
    : 'دسترسی‌های اختصاصی شما در منوی زیر آماده است.';
  return `${top}\n${title}\n${bottom}\n${subtitle}\n\n${roleLine}\n━━━━━━━━━━━━━━━━━━\n${hint}`;
}

function formatBookings(bookings: AnyRecord[], operators: AnyRecord[]) {
  if (!bookings.length) return '📭 هنوز نوبتی برای نمایش ثبت نشده است.';
  return '╭━━━ 📅 فهرست نوبت‌ها ━━━╮\n\n' + bookings.slice(0, 15).map((b, i) => {
    const op = operators.find((o) => Number(o.id) === Number(b.operator_id));
    const status = b.payment_status === 'PAID' ? '✅ پرداخت موفق' : '🕓 در انتظار پرداخت';
    return `🔹 نوبت ${Number(i + 1).toLocaleString('fa-IR')}\n👤 ${b.customer_name || 'مشتری'} | 💈 ${op?.name || b.operator_name || 'آرایشگر'}\n📆 ${b.date || '-'}  •  ⏰ ${b.start_time || '-'} تا ${b.end_time || '-'}\n✂️ ${(b.services || []).join('، ') || '-'}\n💳 ${Number(b.amount || 0).toLocaleString('fa-IR')} تومان\n${status}\n🔖 کد: ${b.ref_id || b.id || '-'}`;
  }).join('\n\n━━━━━━━━━━━━━━\n\n') + (bookings.length > 15 ? `\n\n۱۵ نوبت از ${bookings.length.toLocaleString('fa-IR')} مورد نمایش داده شد.` : '');
}

function formatStats(bookings: AnyRecord[], label: string) {
  const paid = bookings.filter((b) => b.payment_status === 'PAID' && b.is_test !== true);
  const revenue = paid.reduce((sum, b) => sum + Number(b.amount || 0), 0);
  const pending = bookings.filter((b) => b.payment_status !== 'PAID').length;
  return `╭━━━ 📊 گزارش ${label} ━━━╮\n\n` +
    `📅 نوبت‌های قطعی:  ${paid.length.toLocaleString('fa-IR')}\n` +
    `💰 مجموع پرداخت موفق:  ${revenue.toLocaleString('fa-IR')} تومان\n` +
    `🕓 نوبت‌های در انتظار:  ${pending.toLocaleString('fa-IR')}\n\n` +
    '╰━━━━━━━━━━━━━━╯';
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

async function handleCallback(token: string, db: AnyRecord, chatId: string, senderId: string, callback: AnyRecord) {
  const actor = resolveActor(db, senderId);
  const data = String(callback.data || '');
  const isManager = actor.role === 'owner' || actor.role === 'admin';
  const ownId = Number(actor.operator?.id);
  try { await baleCall(token, 'answerCallbackQuery', { callback_query_id: callback.id }); } catch {}

  if (data === 'menu') return sendMessage(token, chatId, menuWelcome(actor.role, actor.operator), mainKeyboard(actor.role));
  if (data === 'stats:all') {
    if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی به گزارش کل سالن ندارید.');
    return sendMessage(token, chatId, formatStats(db.bookings || [], 'کل سالن'), mainKeyboard(actor.role));
  }
  if (data === 'stats:mine') {
    if (actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص اپراتورهاست.');
    const mine = (db.bookings || []).filter((b: AnyRecord) => Number(b.operator_id) === ownId);
    return sendMessage(token, chatId, formatStats(mine, 'شخصی'), mainKeyboard(actor.role));
  }
  if (data === 'bookings:all' || data === 'bookings:mine') {
    if (data === 'bookings:all' && !isManager) return sendMessage(token, chatId, '⛔ اجازه مشاهده نوبت‌های سایر پرسنل را ندارید.');
    if (data === 'bookings:mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص اپراتورهاست.');
    const list = (db.bookings || []).filter((b: AnyRecord) => data === 'bookings:all' || Number(b.operator_id) === ownId).sort((a: AnyRecord, b: AnyRecord) => String(b.date || '').localeCompare(String(a.date || '')));
    return sendMessage(token, chatId, formatBookings(list, db.operators || []), mainKeyboard(actor.role));
  }
  if (data === 'staff') {
    if (!isManager) return sendMessage(token, chatId, '⛔ دسترسی ندارید.');
    const staff = (db.operators || []).filter((o: AnyRecord) => o.role !== 'developer');
    const text = staff.length ? staff.map((o: AnyRecord, i: number) => `${i + 1}) ${o.name}\nشناسه: ${o.username || o.id}\nنقش: ${o.role === 'admin' ? 'ادمین' : 'اپراتور'}\nبله: ${o.bale_chat_id ? 'متصل' : 'متصل نیست'}`).join('\n\n') : 'پرسنلی ثبت نشده است.';
    return sendMessage(token, chatId, `╭━━━ 👥 پرسنل سالن ━━━╮\n\n${text}\n\n╰━━━━━━━━━━━━━━╯`, mainKeyboard(actor.role));
  }
  if (data.startsWith('services:')) {
    const scope = data.split(':')[1];
    if (scope === 'mine' && actor.role !== 'operator') return sendMessage(token, chatId, 'این بخش مخصوص اپراتورهاست.');
    const services = (db.services || []).filter((s: AnyRecord) => scope !== 'mine' || Number(s.operator_id) === ownId);
    const text = services.length ? services.map((s: AnyRecord, i: number) => {
      const op = (db.operators || []).find((o: AnyRecord) => Number(o.id) === Number(s.operator_id));
      return `${i + 1}) ${s.title}\n💈 ${op?.name || 'آرایشگر'} | ${Number(s.duration || 0).toLocaleString('fa-IR')} دقیقه\n💰 ${Number(s.price || 0).toLocaleString('fa-IR')} تومان`;
    }).join('\n\n') : 'خدمتی ثبت نشده است.';
    return sendMessage(token, chatId, `╭━━━ ✂️ خدمات سالن ━━━╮\n\n${text}\n\n╰━━━━━━━━━━━━━━╯`, mainKeyboard(actor.role));
  }
  if (data === 'operators:public') {
    const list = (db.operators || []).filter((o: AnyRecord) => o.role !== 'developer');
    return sendMessage(token, chatId, list.length ? `╭━━━ 💈 آرایشگران سالن ━━━╮\n\n${list.map((o: AnyRecord, i: number) => `${Number(i + 1).toLocaleString('fa-IR')}. ${o.name}`).join('\n')}\n\n╰━━━━━━━━━━━━━━╯` : '💈 هنوز آرایشگری ثبت نشده است.', mainKeyboard(actor.role));
  }
  if (data === 'role_help') {
    if (actor.role !== 'owner') return sendMessage(token, chatId, '⛔ فقط مدیر کل می‌تواند نقش پرسنل را تغییر دهد.');
    return sendMessage(token, chatId, '╭━━━ 🛠️ راهنمای سطح دسترسی ━━━╮\n\nبرای تعیین نقش پرسنل، یکی از دستورهای زیر را ارسال کنید:\n\n/setrole username admin\n/setrole username barber\n\n🔒 نقش مدیر کل از این مسیر قابل تغییر نیست.\n╰━━━━━━━━━━━━━━━━━━━━╯');
  }
  return sendMessage(token, chatId, 'درخواست شناخته نشد. /menu را بفرستید.');
}

export async function POST(
  request: Request,
  context: { params: Promise<{ secret: string }> }
) {
  // Bale's setWebhook API is not documented as supporting Telegram's
  // X-Bot-Api-Secret-Token header. Authenticate with a private URL segment.
  const expectedSecret = String(process.env.BALE_WEBHOOK_SECRET || '').trim();
  const routeParams = await context.params;
  const suppliedSecret = String(routeParams?.secret || '');
  if (!expectedSecret) {
    return NextResponse.json({ ok: false, error: 'Webhook secret is not configured.' }, { status: 503 });
  }
  if (suppliedSecret.length !== expectedSecret.length || suppliedSecret !== expectedSecret) {
    return NextResponse.json({ ok: false }, { status: 404 });
  }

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
    if (!message || !text) return NextResponse.json({ ok: true });
    const senderId = String(message.from?.id || '');
    const chatId = String(message.chat?.id || senderId);
    const actor = resolveActor(db, senderId);

    if (text === '/id') return sendMessage(token, chatId, `شناسه بله شما:\n${senderId}\n\nاین شناسه را در پروفایل پرسنلی خود در سایت ثبت کنید.`).then(() => NextResponse.json({ ok: true }));
    if (text === '/start' || text === '/menu') {
      const greeting = actor.role === 'owner' ? '👑 خوش آمدید مدیر کل.' : actor.role === 'admin' ? '🛡️ خوش آمدید ادمین.' : actor.role === 'operator' ? `💈 خوش آمدید ${actor.operator?.name || 'اپراتور'}.` : 'سلام! به ربات سالن پیرایش الف خوش آمدید.';
      await sendMessage(token, chatId, `${menuWelcome(actor.role, actor.operator)}\n\n${greeting}`, mainKeyboard(actor.role));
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
      await sendMessage(token, chatId, `✅ نقش ${target.name} به ${requestedRole === 'admin' ? 'ادمین' : 'اپراتور'} تغییر کرد.`);
      return NextResponse.json({ ok: true });
    }

    await sendMessage(token, chatId, 'برای مشاهده امکانات، /menu را بفرستید.');
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Bale webhook processing failed:', error);
    return NextResponse.json({ ok: false, error: 'Webhook processing failed.' }, { status: 500 });
  }
}
