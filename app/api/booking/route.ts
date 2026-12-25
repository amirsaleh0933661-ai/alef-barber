import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import { randomBytes, timingSafeEqual } from 'crypto';
import { readOperatorToken, safeOperator } from '@/lib/auth';
import { hashPassword, verifyPassword } from '@/lib/password';
import { normalizeDbVersion, saveVersionedDb } from '@/lib/db-version';
import { getTcartInvoice } from '@/lib/tcart';

const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl = process.env.STORAGE_URL || process.env.REDIS_URL || process.env.KV_URL;
let redisClient: Redis | null = null;
let localReservationBusy = false;


function getRedis(): Redis | null {
  if (!redisClient && redisUrl) {
    redisClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000, lazyConnect: true });
  }
  return redisClient;
}


async function acquireReservationLock(): Promise<null | (() => Promise<void>)> {
  const client = getRedis();
  const key = 'alef_bale_reservation_lock';
  const nonce = randomBytes(16).toString('hex');
  if (client) {
    if (client.status === 'wait') await client.connect();
    const result = await client.set(key, nonce, 'PX', 60000, 'NX');
    if (result !== 'OK') return null;
    return async () => { try { await client.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, key, nonce); } catch (error) { console.error('Booking lock release failed:', error); } };
  }
  if (localReservationBusy) return null;
  localReservationBusy = true;
  return async () => { localReservationBusy = false; };
}

function timeToMins(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function normalizeIranPhone(value: any): string {
  let phone = String(value || '')
    .replace(/[۰-۹]/g, (d: string) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d: string) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[^\d+]/g, '')
    .replace(/^\+/, '');
  if (phone.startsWith('0098')) phone = '0' + phone.slice(4);
  else if (phone.startsWith('98')) phone = '0' + phone.slice(2);
  else if (phone.startsWith('9') && phone.length === 10) phone = '0' + phone;
  return /^09\d{9}$/.test(phone) ? phone : phone.replace(/\D/g, '');
}

function resolveCustomerChatIdForBooking(db: any, booking: any): string {
  if (String(booking.customer_chat_id || '').trim()) return String(booking.customer_chat_id).trim();
  const phone = normalizeIranPhone(booking.customer_phone);
  const link = (db.customer_bale_links || []).find((x: any) => normalizeIranPhone(x.phone) === phone);
  if (link?.chat_id) booking.customer_chat_id = String(link.chat_id);
  return String(booking.customer_chat_id || '');
}

function minsToTime(m: number): string {
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

async function getDb() {
  const client = getRedis();

  if (client) {
    try {
      const cached = await client.get('alef_barber_db');
      if (cached) return normalizeDbVersion(JSON.parse(cached));
    } catch (err) { throw new Error('اتصال به پایگاه داده برقرار نشد.'); }
  }

  if (!client && process.env.NODE_ENV === 'production') throw new Error('Redis is required for production data storage.');

  try {
    if (fs.existsSync(dbPath)) {
      return normalizeDbVersion(JSON.parse(fs.readFileSync(dbPath, 'utf8')));
    }
  } catch (e) {}

  return normalizeDbVersion({
    operators: [], services: [], discounts: [], slots: [], bookings: [], shifts: [],
    intervals: [], current_theme: 'default', portfolios: [], off_days: [],
    salon_info: { name: 'سالن پیرایش الف', tcart_api_key: '', tcart_callback_secret: '', bale_bot_token: '' }
  });
}

async function saveDb(data: any) {
  const client = getRedis();

  if (client) {
    try {
      await saveVersionedDb(client, 'alef_barber_db', data);
      return;
    } catch (err) { throw new Error(err instanceof Error ? err.message : 'ذخیره در پایگاه داده انجام نشد.'); }
  }

  if (process.env.NODE_ENV === 'production') throw new Error('Redis is required for production data storage.');

  try {
    data._version = Number(data._version || 0) + 1;
    fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) { throw new Error('ذخیره اطلاعات در فایل محلی انجام نشد.'); }
}

async function sendBaleNotification(
  db: any,
  operatorId: number,
  bookingDetails: any
) {
  try {
    const token = String(
      db?.salon_info?.bale_bot_token || process.env.BALE_BOT_TOKEN || ''
    ).trim();

    const operator = (db.operators || []).find(
      (o: any) => Number(o.id) === Number(operatorId)
    );

    const chatId = String(
      operator?.bale_chat_id || ''
    ).trim();

    if (!token || !chatId) {
      console.log('Bale notification skipped: token or chat ID missing');
      return false;
    }

    const message = `🔔 نوبت جدید و موفق در سالن ثبت شد!

👤 مشتری: ${bookingDetails.customer_name || 'نامشخص'}
📞 شماره تماس: ${bookingDetails.customer_phone || 'نامشخص'}
✂️ خدمات: ${(bookingDetails.services || []).join('، ')}
📅 تاریخ: ${bookingDetails.date}
⏰ ساعت رزرو: ${bookingDetails.start_time} الی ${bookingDetails.end_time}
💰 مبلغ پرداختی: ${Number(bookingDetails.amount || 0).toLocaleString('fa-IR')} تومان
🔖 کد پیگیری: ${bookingDetails.ref_id || bookingDetails.id}`;

    const response = await fetch(
      `https://tapi.bale.ai/bot${token}/sendMessage`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          chat_id: chatId,
          text: message
        }),
        signal: AbortSignal.timeout(10000)
      }
    );

    const result = await response.json();

    if (!response.ok || !result.ok) {
      console.error('Bale API error:', result);
      return false;
    }

    console.log('Bale notification sent successfully');
    return true;
  } catch (error) {
    console.error('Bale notification error:', error);
    return false;
  }
}

async function sendCustomerBaleConfirmation(db: any, booking: any): Promise<boolean> {
  const token = String(db?.salon_info?.bale_bot_token || process.env.BALE_BOT_TOKEN || '').trim();
  const chatId = String(booking.customer_chat_id || '').trim();
  if (!token || !chatId) return false;

  const salon = db.salon_info || {};
  const operator = (db.operators || []).find((item: any) => Number(item.id) === Number(booking.operator_id));
  const services = Array.isArray(booking.services) ? booking.services.join('، ') : String(booking.services || '-');
  const address = String(salon.address || '').trim();
  const mapUrl = String(salon.map_url || '').trim();
  const message = `🎉 پرداخت شما با موفقیت تأیید شد؛ نوبتتان قطعی است!

🌿 از انتخاب سالن ${salon.name || 'الف'} سپاسگزاریم.

💈 آرایشگر: ${operator?.name || booking.operator_name || '-'}
📅 تاریخ: ${booking.date || '-'}
⏰ ساعت حضور: ${booking.start_time || '-'}
🕒 پایان تقریبی: ${booking.end_time || '-'}
✂️ خدمات: ${services}
⏳ مدت زمان: ${booking.duration ? `${booking.duration} دقیقه` : 'طبق زمان‌بندی خدمات'}
💰 مبلغ پرداخت‌شده: ${Number(booking.amount || 0).toLocaleString('fa-IR')} تومان
🔖 کد پیگیری: ${booking.ref_id || booking.id}

📌 نکات مهم پیش از مراجعه:
۱) لطفاً حداقل ۱۵ دقیقه زودتر از ساعت رزرو در سالن حضور داشته باشید.
۲) اگر زمان نوبت بگذرد و مراجعه نکنید، نوبت از دست‌رفته محسوب می‌شود و سالن تعهدی برای نگه‌داشتن آن یا جابه‌جایی نوبت‌های بعدی ندارد.
۳) برای دریافت خدمات پس از ازدست‌رفتن نوبت، با آرایشگر هماهنگ کنید و در اولین زمان خالی بعدی مراجعه کنید.
۴) برای تغییر ساعت یا خدمات، از قبل با سالن هماهنگ کنید.
۵) کد پیگیری را تا پایان مراجعه نگه دارید.

${salon.arrival_rule ? `📍 توضیح سالن: ${String(salon.arrival_rule)}\n` : ''}${salon.cancellation_rule ? `📌 قوانین سالن: ${String(salon.cancellation_rule)}\n` : ''}${address ? `🏠 آدرس سالن: ${address}\n` : ''}${mapUrl ? `🗺 مسیر سالن: ${mapUrl}\n` : ''}
منتظر دیدارتان هستیم ❤️`;

  try {
    const response = await fetch(`https://tapi.bale.ai/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message }),
      signal: AbortSignal.timeout(12000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
      console.error('Customer Bale confirmation failed:', result);
      return false;
    }
    return true;
  } catch (error) {
    console.error('Customer Bale confirmation request failed:', error);
    return false;
  }
}

/* ارسال اعلان آزمایشی بله */
async function sendTestBaleNotification(
  db: any,
  operator: any,
  booking: any
) {
  const token = String(
    db?.salon_info?.bale_bot_token || process.env.BALE_BOT_TOKEN || ''
  ).trim();

  const chatId = String(
    operator?.bale_chat_id || ''
  ).trim();

  if (!token) {
    return {
      success: false,
      message: 'توکن ربات بله در تنظیمات سالن ثبت نشده است.'
    };
  }

  if (!chatId) {
    return {
      success: false,
      message: `چت‌آیدی بله برای آرایشگر ${operator?.name || ''} ثبت نشده است.`
    };
  }

  try {
    const message = `🧪 اعلان آزمایشی پرداخت موفق

✅ این یک پیام تست از پنل مدیریت سالن است.

👤 آرایشگر: ${operator.name}
👤 مشتری آزمایشی: مشتری تست
✂️ خدمات: تست پرداخت
📅 تاریخ: ${booking.date}
⏰ ساعت: ${booking.start_time} الی ${booking.end_time}
💰 مبلغ: ۰ تومان

شناسه تست: ${booking.id}

این نوبت واقعی نیست و در محاسبات مالی نباید لحاظ شود.`;

    const response = await fetch(
      `https://tapi.bale.ai/bot${token}/sendMessage`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          chat_id: chatId,
          text: message
        }),
        signal: AbortSignal.timeout(15000)
      }
    );

    let result: any = {};

    try {
      result = await response.json();
    } catch (e) {}

    if (!response.ok || !result.ok) {
      console.error('Bale test notification error:', result);

      return {
        success: false,
        message: result.description || 'ارسال پیام آزمایشی توسط بله تأیید نشد.'
      };
    }

    return {
      success: true,
      message: 'پیام آزمایشی با موفقیت به بله ارسال شد.'
    };
  } catch (error: any) {
    console.error('Bale test notification exception:', error);

    return {
      success: false,
      message: 'ارتباط با سرور بله برقرار نشد.'
    };
  }
}

export async function GET(req: Request) {
  const db = await getDb();
  const url = new URL(req.url);
  const operatorView = url.searchParams.get('view') === 'operator';
  // Never expose credentials to browsers, including the owner panel.
  const safeSalonInfo = () => {
    const info = { ...(db.salon_info || {}) };
    const hasTcartApiKey = Boolean(info.tcart_api_key || process.env.TCART_API_KEY);
    const hasTcartCallbackSecret = Boolean(info.tcart_callback_secret || process.env.TCART_CALLBACK_SECRET);
    const hasBaleBotToken = Boolean(info.bale_bot_token || process.env.BALE_BOT_TOKEN);
    delete info.tcart_api_key;
    delete info.tcart_callback_secret;
    delete info.bale_bot_token;
    return { ...info, has_tcart_api_key: hasTcartApiKey, has_tcart_callback_secret: hasTcartCallbackSecret, has_bale_bot_token: hasBaleBotToken };
  };
  const paidBookings = (db.bookings || []).filter((b: any) => b.payment_status === 'PAID');
  const { _version: _dbVersion, customer_bale_links: _customerBaleLinks, ...publicDb } = db;
  // Availability is consumed only by confirmed, successfully paid bookings.
  // Pending invoices are temporary payment attempts, not confirmed reservations.
  const availabilityBookings = (db.bookings || []).filter((b: any) =>
    String(b.payment_status || '').toUpperCase() === 'PAID' &&
    String(b.status || '').toUpperCase() === 'CONFIRMED' &&
    !b.is_test &&
    !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())
  );

  if (operatorView) {
    const secret = String(process.env.AUTH_SECRET || '').trim();
    const session = readOperatorToken(req, secret);
    if (!session) return NextResponse.json({ error: 'برای مشاهده پنل ابتدا وارد شوید.' }, { status: 401 });
    let actor = (db.operators || []).find((o: any) => Number(o.id) === session.operatorId);
    if (!actor && session.operatorId === 99 && process.env.SITE_OWNER_USERNAME) actor = { id: 99, username: process.env.SITE_OWNER_USERNAME, name: 'مدیر کل', role: 'developer' };
    if (!actor) return NextResponse.json({ error: 'حساب کاربری معتبر نیست.' }, { status: 401 });
    const isOwner = actor.role === 'developer' || actor.role === 'owner' || String(actor.username || '').toLowerCase() === 'admin' || Number(actor.id) === 99;
    const opId = Number(actor.id);
    const filterOwn = (items: any[]) => isOwner ? items : items.filter((x: any) => Number(x.operator_id) === opId);
    const operators = (isOwner ? (db.operators || []) : [actor]).map((o: any) => safeOperator(o));
    const operatorBookings = (isOwner ? paidBookings : paidBookings.filter((b: any) => Number(b.operator_id) === opId)).map((b: any) => { const { customer_access_token: _access, customer_chat_id: _customerChatId, payment_url: _paymentUrl, tcart_invoice_id: _invoice, ...safe } = b; return safe; });
    return NextResponse.json({
      ...publicDb,
      operators,
      bookings: operatorBookings,
      services: filterOwn(db.services || []),
      portfolios: filterOwn(db.portfolios || []),
      intervals: filterOwn(db.intervals || []),
      off_days: filterOwn(db.off_days || []),
      discounts: filterOwn(db.discounts || []),
      salon_info: safeSalonInfo()
    }, { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } });
  }

  // Public booking data only: never return operator passwords, internal chat IDs,
  // API credentials, customer names, phone numbers, or payment references.
  const operators = (db.operators || []).filter((o: any) => ['barber', 'operator'].includes(String(o.role || '').toLowerCase())).map((o: any) => {
    const { password: _password, username: _username, bale_chat_id: _chatId, ...publicOperator } = o;
    return publicOperator;
  });
  const publicSlotBookings = availabilityBookings.map((b: any) => ({
    operator_id: b.operator_id, date: b.date, start_time: b.start_time,
    end_time: b.end_time, duration: b.duration, payment_status: b.payment_status
  }));
  return NextResponse.json({
    ...publicDb,
    operators,
    bookings: publicSlotBookings,
    salon_info: safeSalonInfo(),
    bale_bot_username: String(process.env.BALE_BOT_USERNAME || db?.salon_info?.bale_bot_username || '').replace(/^@/, '').trim()
  }, { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } });
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    let db = await getDb();
    const action = String(body.action || '');
    const protectedActions = new Set([
      'send_test_payment_notification', 'update_salon_info', 'add_operator', 'delete_operator',
      'update_operator_profile', 'add_discount', 'delete_discount', 'add_portfolio', 'delete_portfolio',
      'add_service', 'delete_service', 'add_interval', 'delete_interval', 'toggle_off_day',
      'change_password', 'reset_all_bookings', 'submit_manual_payment_code', 'set_theme', 'cancel_booking'
    ]);
    if (protectedActions.has(action)) {
      const authSecret = String(process.env.AUTH_SECRET || '').trim();
      const session = readOperatorToken(req, authSecret);
      if (!session) return NextResponse.json({ success: false, error: 'ابتدا وارد پنل شوید.' }, { status: 401 });
      let actor = (db.operators || []).find((o: any) => Number(o.id) === session.operatorId);
      if (!actor && session.operatorId === 99 && process.env.SITE_OWNER_USERNAME) actor = { id: 99, username: process.env.SITE_OWNER_USERNAME, role: 'developer' };
      if (!actor) return NextResponse.json({ success: false, error: 'حساب کاربری معتبر نیست.' }, { status: 401 });
      const isOwner = actor.role === 'developer' || actor.role === 'owner' || String(actor.username || '').toLowerCase() === 'admin' || Number(actor.id) === 99;
      const ownerOnly = new Set(['send_test_payment_notification', 'update_salon_info', 'add_operator', 'delete_operator', 'reset_all_bookings', 'submit_manual_payment_code', 'set_theme']);
      if (ownerOnly.has(action) && !isOwner) return NextResponse.json({ success: false, error: 'این عملیات فقط برای مدیر کل مجاز است.' }, { status: 403 });
      if (!isOwner) {
        if (!['barber', 'operator'].includes(String(actor.role || '').toLowerCase())) return NextResponse.json({ success: false, error: 'دسترسی مجاز نیست.' }, { status: 403 });
        const ownId = Number(actor.id);
        let targetOperatorId = Number(body.operator_id || 0);
        if (action === 'delete_service') targetOperatorId = Number((db.services || []).find((x: any) => String(x.id) === String(body.service_id))?.operator_id || 0);
        if (action === 'delete_portfolio') targetOperatorId = Number((db.portfolios || []).find((x: any) => String(x.id) === String(body.portfolio_id))?.operator_id || 0);
        if (action === 'delete_interval') targetOperatorId = Number((db.intervals || []).find((x: any) => String(x.id) === String(body.interval_id))?.operator_id || 0);
        if (action === 'delete_discount') targetOperatorId = Number((db.discounts || []).find((x: any) => String(x.code).toUpperCase() === String(body.code || '').toUpperCase())?.operator_id || 0);
        if (action === 'cancel_booking') targetOperatorId = Number((db.bookings || []).find((x: any) => String(x.id) === String(body.booking_id || body.code) || String(x.ref_id) === String(body.booking_id || body.code))?.operator_id || 0);
        if (targetOperatorId !== ownId) return NextResponse.json({ success: false, error: 'اجازه تغییر اطلاعات آرایشگر دیگر را ندارید.' }, { status: 403 });
      }
    }

    /* =========================================
       آزمایش پرداخت و اعلان بله
    ========================================= */
    if (body.action === 'send_test_payment_notification') {
      // The signed owner session was already validated by protectedActions above.
      const operatorId = Number(body.operator_id);

      if (!operatorId) {
        return NextResponse.json(
          {
            success: false,
            message: 'آرایشگر انتخاب نشده است.'
          },
          { status: 400 }
        );
      }

      const operator = (db.operators || []).find(
        (o: any) =>
          Number(o.id) === operatorId &&
          o.role !== 'developer'
      );

      if (!operator) {
        return NextResponse.json(
          {
            success: false,
            message: 'آرایشگر موردنظر پیدا نشد.'
          },
          { status: 404 }
        );
      }

      const testRequestId = String(body.test_request_id || '').trim();

      if (!testRequestId || testRequestId.length > 150) {
        return NextResponse.json(
          {
            success: false,
            message: 'شناسه درخواست آزمایشی معتبر نیست.'
          },
          { status: 400 }
        );
      }

      db.bookings = db.bookings || [];

      const testBookingId = `TEST_${testRequestId}`;

      let booking = db.bookings.find(
        (b: any) => String(b.id) === testBookingId
      );

      if (booking?.notification_status === 'sent') {
        return NextResponse.json({
          success: true,
          already_sent: true,
          message: 'این اعلان قبلاً با موفقیت ارسال شده است.',
          booking
        });
      }

      if (!booking) {
        booking = {
          id: testBookingId,
          operator_id: operatorId,
          operator_name: operator.name,
          date: String(body.date || ''),
          start_time: '12:00',
          end_time: '12:30',
          duration: 30,
          customer_name: 'مشتری تست',
          customer_phone: '00000000000',
          services: ['تست پرداخت'],
          amount: 0,
          payment_status: 'PAID',
          payment_method: 'TEST',
          is_test: true,
          test_request_id: testRequestId,
          notification_status: 'pending',
          created_at: new Date().toISOString()
        };

        db.bookings.unshift(booking);
        await saveDb(db);
      }

      booking.notification_status = 'sending';
      await saveDb(db);

      const notification = await sendTestBaleNotification(
        db,
        operator,
        booking
      );

      if (notification.success) {
        booking.notification_status = 'sent';
        booking.bale_notified_at = new Date().toISOString();

        await saveDb(db);

        return NextResponse.json({
          success: true,
          message: notification.message,
          booking
        });
      }

      booking.notification_status = 'failed';
      booking.notification_error = notification.message;

      await saveDb(db);

      return NextResponse.json(
        {
          success: false,
          message: notification.message,
          booking
        },
        { status: 502 }
      );
    }

    /* اتصال امن نوبت سایت به حساب بله مشتری */
    if (body.action === 'create_bale_link') {
      const booking = (db.bookings || []).find((b: any) => String(b.id) === String(body.booking_id));
      if (!booking) return NextResponse.json({ success: false, error: 'نوبت پیدا نشد.' }, { status: 404 });
      const receivedAccess = String(body.access_token || '');
      const storedAccess = String(booking.customer_access_token || '');
      if (!receivedAccess || !storedAccess) return NextResponse.json({ success: false, error: 'دسترسی معتبر نیست.' }, { status: 404 });
      const a = Buffer.from(receivedAccess); const b = Buffer.from(storedAccess);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return NextResponse.json({ success: false, error: 'دسترسی معتبر نیست.' }, { status: 404 });
      if (String(booking.payment_status || '').toUpperCase() !== 'PAID') return NextResponse.json({ success: false, error: 'ابتدا پرداخت نوبت باید تأیید شود.' }, { status: 409 });
      const username = String(process.env.BALE_BOT_USERNAME || db?.salon_info?.bale_bot_username || '').replace(/^@/, '').trim();
      if (!username || !/^[a-zA-Z0-9_]{5,32}$/.test(username)) return NextResponse.json({ success: false, error: 'نام کاربری ربات بله تنظیم نشده است.' }, { status: 503 });
      const linkCode = randomBytes(18).toString('hex');
      booking.bale_link_code = linkCode;
      booking.bale_link_expires_at = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await saveDb(db);
      return NextResponse.json({ success: true, url: `https://ble.ir/${username}?start=link_${linkCode}` });
    }

    /* =========================================
       بررسی وضعیت پرداخت خودکار
    ========================================= */
    if (body.action === 'check_booking_status') {
      const bookingId = body.booking_id;

      const booking = (db.bookings || []).find(
        (b: any) => b.id === bookingId || b.ref_id === bookingId
      );

      if (!booking) return NextResponse.json({ found: false });
      const receivedAccess = String(body.access_token || '');
      const storedAccess = String(booking.customer_access_token || '');
      if (!receivedAccess || !storedAccess) return NextResponse.json({ found: false }, { status: 404 });
      const receivedBuffer = Buffer.from(receivedAccess);
      const storedBuffer = Buffer.from(storedAccess);
      if (receivedBuffer.length !== storedBuffer.length || !timingSafeEqual(receivedBuffer, storedBuffer)) {
        return NextResponse.json({ found: false }, { status: 404 });
      }

      // اگر callback درگاه به هر دلیل نرسیده باشد، وضعیت را مستقیماً از تیکارت استعلام می‌کنیم.
      if (String(booking.payment_status || '').toUpperCase() !== 'PAID' && booking.tcart_invoice_id) {
        const apiKey = String(db?.salon_info?.tcart_api_key || process.env.TCART_API_KEY || '').trim();
        const callbackSecret = String(db?.salon_info?.tcart_callback_secret || process.env.TCART_CALLBACK_SECRET || '').trim();
        if (apiKey) {
          try {
            const invoiceResponse = await getTcartInvoice({ apiKey, callbackSecret }, String(booking.tcart_invoice_id));
            const invoice = invoiceResponse?.invoice || invoiceResponse?.data?.invoice || invoiceResponse?.data || invoiceResponse;
            const externalOrderId = String(invoice.external_order_id || '');
            const invoiceAmount = Number(invoice.base_price_toman ?? invoice.amount_toman ?? invoice.amount ?? 0);
            const isPaid = String(invoice.status || '').toLowerCase() === 'paid'
              && externalOrderId === String(booking.id)
              && invoiceAmount === Number(booking.amount || 0);
            if (isPaid) {
              const firstConfirmation = String(booking.payment_status || '').toUpperCase() !== 'PAID';
              booking.payment_status = 'PAID';
              booking.status = 'CONFIRMED';
              booking.paid_at = booking.paid_at || new Date().toISOString();
              booking.confirmed_at = booking.confirmed_at || booking.paid_at;
              booking.ref_id = String(invoice.tracking_code || booking.ref_id || booking.id);
              if (firstConfirmation && booking.discount_applied) {
                const discount = (db.discounts || []).find((d: any) => String(d.code).toUpperCase() === String(booking.discount_applied).toUpperCase());
                if (discount) discount.usage_count = Number(discount.usage_count || 0) + 1;
              }
              await saveDb(db);
            }
          } catch (error) {
            console.error('TCart polling verification failed:', error);
          }
        }
      }

      if (String(booking.payment_status || '').toUpperCase() === 'PAID') {
        resolveCustomerChatIdForBooking(db, booking);
        if (booking.notification_status !== 'sent') {
          const sent = await sendBaleNotification(db, booking.operator_id, booking);
          if (sent) {
            booking.notification_status = 'sent';
            booking.bale_notified_at = new Date().toISOString();
            await saveDb(db);
          }
        }
        // مسیر استعلام هر پنج‌ثانیه‌ای نیز باید همان پیام کامل مسیر callback را برای مشتری بفرستد.
        if (booking.customer_chat_id && !booking.customer_bale_notified_at) {
          const customerSent = await sendCustomerBaleConfirmation(db, booking);
          if (customerSent) {
            booking.customer_bale_notified_at = new Date().toISOString();
            await saveDb(db);
          }
        }
        const { customer_access_token: _access, ...publicBooking } = booking;
        return NextResponse.json({ found: true, paid: true, booking: { ...publicBooking, bale_link_access_token: _access || '' } });
      }

      return NextResponse.json({ found: true, paid: false });
    }

    /* =========================================
       ثبت کد پرداخت دستی و تایید نهایی
    ========================================= */
    if (body.action === 'submit_manual_payment_code') {
      const { booking_id, manual_ref } = body;
      const cleanRef = String(manual_ref || '').trim();

      if (!cleanRef || cleanRef.length < 3) {
        return NextResponse.json(
          { error: 'کد رهگیری یا فیش وارد شده معتبر نیست.' },
          { status: 400 }
        );
      }

      const booking = (db.bookings || []).find(
        (b: any) => b.id === booking_id
      );

      if (booking) {
        const wasAlreadyPaid = String(booking.payment_status || '').toUpperCase() === 'PAID';
        if (wasAlreadyPaid && booking.notification_status === 'sent' &&
            (!resolveCustomerChatIdForBooking(db, booking) || booking.customer_bale_notified_at)) {
          return NextResponse.json({ success: true, alreadyPaid: true, booking });
        }
        booking.payment_status = 'PAID';
        booking.status = 'CONFIRMED';
        booking.paid_at = booking.paid_at || new Date().toISOString();
        booking.ref_id = cleanRef;
        resolveCustomerChatIdForBooking(db, booking);

        if (!wasAlreadyPaid && booking.discount_applied) {
          db.discounts = db.discounts || [];

          const disc = db.discounts.find(
            (d: any) => d.code === booking.discount_applied
          );

          if (disc) {
            disc.usage_count = (disc.usage_count || 0) + 1;
          }
        }

        const sent = booking.notification_status === 'sent' ? true : await sendBaleNotification(db, booking.operator_id, booking);
        if (sent) {
          booking.notification_status = 'sent';
          booking.bale_notified_at = new Date().toISOString();
        } else {
          booking.notification_status = 'failed';
        }

        await saveDb(db);
        if (booking.customer_chat_id && !booking.customer_bale_notified_at) {
          const customerSent = await sendCustomerBaleConfirmation(db, booking);
          if (customerSent) {
            booking.customer_bale_notified_at = new Date().toISOString();
            await saveDb(db);
          }
        }

        return NextResponse.json({
          success: true,
          booking: { ...booking, customer_bale_notification_pending: Boolean(booking.customer_chat_id && !booking.customer_bale_notified_at) }
        });
      }

      return NextResponse.json(
        { error: 'سفارش یافت نشد.' },
        { status: 404 }
      );
    }

    /* =========================================
       لغو نوبت
    ========================================= */
    if (
      body.action === 'cancel_booking' ||
      body.action === 'cancel_booking_by_customer'
    ) {
      const bId = body.booking_id || body.code;

      if (!bId) {
        return NextResponse.json(
          { error: 'شناسه یا کد نوبت ارسال نشده است.' },
          { status: 400 }
        );
      }

      const cleanCode = String(bId).trim().toUpperCase();

      db.bookings = db.bookings || [];

      const idx = db.bookings.findIndex((b: any) => {
        const idMatch =
          b.id && String(b.id).trim().toUpperCase() === cleanCode;

        const refMatch =
          b.ref_id && String(b.ref_id).trim().toUpperCase() === cleanCode;

        return idMatch || refMatch;
      });

      if (idx === -1) {
        return NextResponse.json(
          { error: 'نوبتی با این مشخصات یافت نشد.' },
          { status: 404 }
        );
      }

      const target = db.bookings[idx];
      if (body.action === 'cancel_booking_by_customer') {
        const normalizePhone = (value: any) => String(value || '').replace(/[۰-۹]/g, (d: string) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d: string) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\\D/g, '');
        const suppliedPhone = normalizePhone(body.customer_phone);
        const storedPhone = normalizePhone(target.customer_phone);
        if (!suppliedPhone || suppliedPhone.length < 10 || !storedPhone || suppliedPhone !== storedPhone) {
          return NextResponse.json({ success: false, error: 'کد پیگیری یا شماره موبایل صحیح نیست.' }, { status: 404 });
        }
      }

      if (['CANCELLED', 'CANCELED'].includes(String(target.status || '').toUpperCase())) {
        return NextResponse.json({ success: true, alreadyCancelled: true, refund_status: target.refund_status || (String(target.payment_status || '').toUpperCase() === 'PAID' ? 'PENDING_MANUAL_REVIEW' : 'NOT_APPLICABLE') });
      }

      const op = (db.operators || []).find(
        (o: any) => Number(o.id) === Number(target.operator_id)
      );
      target.status = 'CANCELLED';
      target.cancelled_at = new Date().toISOString();
      target.cancelled_by = body.action === 'cancel_booking_by_customer' ? 'customer' : 'staff';
      target.refund_status = String(target.payment_status || '').toUpperCase() === 'PAID' ? 'PENDING_MANUAL_REVIEW' : 'NOT_APPLICABLE';
      target.cancellation_note = String(body.reason || '').trim().slice(0, 300);

      await saveDb(db);

      return NextResponse.json({
        success: true,
        operator_name: op?.name || 'آرایشگر',
        operator_phone: op?.phone || '',
        date: target.date,
        time: target.start_time,
        refund_status: target.refund_status,
        message: target.refund_status === 'PENDING_MANUAL_REVIEW' ? 'نوبت لغو شد؛ بازپرداخت وجه به‌صورت خودکار انجام نشده و باید جداگانه بررسی شود.' : 'نوبت لغو شد.'
      });
    }

    if (body.action === 'set_theme') {
      if (!['light', 'dark'].includes(String(body.theme))) return NextResponse.json({ success: false, error: 'تم معتبر نیست.' }, { status: 400 });
      db.current_theme = body.theme;
      await saveDb(db);
      return NextResponse.json({ success: true });
    }

    if (body.action === 'update_salon_info') {
      db.salon_info = {
        ...db.salon_info,
        name: body.name ?? db.salon_info.name,
        phone: body.phone ?? db.salon_info.phone,
        address: body.address ?? db.salon_info.address,
        instagram: body.instagram ?? db.salon_info.instagram,
        map_url: body.map_url ?? db.salon_info.map_url,
        arrival_rule: body.arrival_rule ?? db.salon_info.arrival_rule,
        cancellation_rule: body.cancellation_rule ?? db.salon_info.cancellation_rule,
        tcart_api_key: String(body.tcart_api_key || '').trim() || db.salon_info.tcart_api_key || '',
        bale_bot_token: String(body.bale_bot_token || '').trim() || db.salon_info.bale_bot_token || ''
      };

      await saveDb(db);

      return NextResponse.json({
        success: true,
        salon_info: {
          ...Object.fromEntries(Object.entries(db.salon_info).filter(([key]) => !['tcart_api_key', 'tcart_callback_secret', 'bale_bot_token'].includes(key))),
          has_tcart_api_key: Boolean(db.salon_info.tcart_api_key || process.env.TCART_API_KEY),
          has_tcart_callback_secret: Boolean(db.salon_info.tcart_callback_secret || process.env.TCART_CALLBACK_SECRET),
          has_bale_bot_token: Boolean(db.salon_info.bale_bot_token || process.env.BALE_BOT_TOKEN)
        }
      });
    }

    if (body.action === 'add_operator') {
      const { name, username, password, phone } = body;
      const cleanName = String(name || '').trim();
      const cleanUsername = String(username || '').trim().toLowerCase();
      const cleanPassword = String(password || '').trim();
      if (cleanName.length < 2 || cleanName.length > 80 || !/^[a-zA-Z0-9_]{3,30}$/.test(cleanUsername) || cleanPassword.length < 6 || cleanPassword.length > 100) {
        return NextResponse.json({ success: false, error: 'نام، نام کاربری یا رمز عبور معتبر نیست. رمز باید حداقل ۶ نویسه باشد.' }, { status: 400 });
      }
      if ((db.operators || []).some((o: any) => String(o.username || '').toLowerCase() === cleanUsername)) {
        return NextResponse.json({ success: false, error: 'این نام کاربری قبلاً ثبت شده است.' }, { status: 409 });
      }

      db.operators = db.operators || [];

      const newOp = {
        id: Date.now(),
        name: cleanName,
        username: cleanUsername,
        password: hashPassword(cleanPassword),
        phone: phone ? phone.trim() : '',
        instagram: '',
        min_advance_hours: 3,
        bale_chat_id: '',
        role: 'barber'
      };

      db.operators.push(newOp);

      await saveDb(db);

      return NextResponse.json({
        success: true,
        operator: safeOperator(newOp)
      });
    }

    if (body.action === 'delete_operator') {
      const opId = Number(body.operator_id);

      db.operators = (db.operators || []).filter(
        (o: any) => o.id !== opId
      );

      db.services = (db.services || []).filter(
        (s: any) => s.operator_id !== opId
      );

      db.portfolios = (db.portfolios || []).filter(
        (p: any) => p.operator_id !== opId
      );

      db.intervals = (db.intervals || []).filter(
        (i: any) => i.operator_id !== opId
      );

      db.discounts = (db.discounts || []).filter(
        (d: any) => d.operator_id !== opId
      );

      await saveDb(db);

      return NextResponse.json({ success: true });
    }

    if (body.action === 'update_operator_profile') {
      const {
        operator_id,
        phone,
        instagram,
        min_advance_hours,
        bale_chat_id
      } = body;

      const op = (db.operators || []).find(
        (o: any) => o.id === Number(operator_id)
      );

      if (op) {
        if (phone !== undefined) op.phone = phone.trim();

        if (instagram !== undefined) {
          op.instagram = instagram.trim().replace('@', '');
        }

        if (min_advance_hours !== undefined) {
          op.min_advance_hours = Number(min_advance_hours) || 0;
        }

        if (bale_chat_id !== undefined) {
          op.bale_chat_id = bale_chat_id.trim();
        }

        await saveDb(db);

        return NextResponse.json({
          success: true,
          operator: safeOperator(op)
        });
      }

      return NextResponse.json(
        { error: 'آرایشگر یافت نشد' },
        { status: 404 }
      );
    }

    if (body.action === 'add_discount') {
      const { code, type, value, operator_id } = body;

      db.discounts = db.discounts || [];

      const cleanCode = code.trim().toUpperCase();

      const existingIdx = db.discounts.findIndex(
        (d: any) => d.code === cleanCode
      );

      const newDisc = {
        code: cleanCode,
        type: type || 'percent',
        value: Number(value) || 0,
        operator_id: operator_id ? Number(operator_id) : null,
        usage_count:
          existingIdx >= 0
            ? (db.discounts[existingIdx].usage_count || 0)
            : 0,
        active: true
      };

      if (existingIdx >= 0) {
        db.discounts[existingIdx] = {
          ...db.discounts[existingIdx],
          ...newDisc
        };
      } else {
        db.discounts.push(newDisc);
      }

      await saveDb(db);

      return NextResponse.json({
        success: true,
        discounts: db.discounts
      });
    }

    if (body.action === 'delete_discount') {
      db.discounts = (db.discounts || []).filter(
        (d: any) => d.code !== body.code
      );

      await saveDb(db);

      return NextResponse.json({
        success: true,
        discounts: db.discounts
      });
    }

    if (body.action === 'add_portfolio') {
      const { operator_id, title, image } = body;

      db.portfolios = db.portfolios || [];

      const newPort = {
        id: 'p_' + Date.now(),
        operator_id: Number(operator_id),
        title,
        image
      };

      db.portfolios.unshift(newPort);

      await saveDb(db);

      return NextResponse.json({
        success: true,
        portfolio: newPort
      });
    }

    if (body.action === 'delete_portfolio') {
      db.portfolios = (db.portfolios || []).filter(
        (p: any) => p.id !== body.portfolio_id
      );

      await saveDb(db);

      return NextResponse.json({ success: true });
    }

    if (body.action === 'add_service') {
      const { operator_id, title, duration, price } = body;

      db.services = db.services || [];

      const newSrv = {
        id: 'srv_' + Date.now(),
        operator_id: Number(operator_id),
        title,
        duration: Number(duration),
        price: Number(price)
      };

      db.services.push(newSrv);

      await saveDb(db);

      return NextResponse.json({
        success: true,
        service: newSrv
      });
    }

    if (body.action === 'delete_service') {
      db.services = (db.services || []).filter(
        (s: any) => s.id !== body.service_id
      );

      await saveDb(db);

      return NextResponse.json({ success: true });
    }

    if (body.action === 'add_interval') {
      const { operator_id, date, start_time, end_time } = body;

      db.intervals = db.intervals || [];

      const newInt = {
        id: 'int_' + Date.now(),
        operator_id: Number(operator_id),
        date,
        start_time,
        end_time
      };

      db.intervals.push(newInt);

      await saveDb(db);

      return NextResponse.json({ success: true });
    }

    if (body.action === 'delete_interval') {
      db.intervals = (db.intervals || []).filter(
        (i: any) => i.id !== body.interval_id
      );

      await saveDb(db);

      return NextResponse.json({ success: true });
    }

    if (body.action === 'toggle_off_day') {
      const { operator_id, date } = body;

      db.off_days = db.off_days || [];

      const idx = db.off_days.findIndex(
        (o: any) =>
          o.operator_id === Number(operator_id) &&
          o.date === date
      );

      let is_off = false;

      if (idx >= 0) {
        db.off_days.splice(idx, 1);
        is_off = false;
      } else {
        db.off_days.push({
          operator_id: Number(operator_id),
          date
        });
        is_off = true;
      }

      await saveDb(db);

      return NextResponse.json({
        success: true,
        is_off
      });
    }

    if (body.action === 'change_password') {
      const { operator_id, old_password, new_password } = body;

      const op = (db.operators || []).find(
        (o: any) => o.id === Number(operator_id)
      );

      if (String(new_password || '').trim().length < 6 || String(new_password || '').trim().length > 100) return NextResponse.json({ success: false, error: 'رمز جدید باید بین ۶ تا ۱۰۰ نویسه باشد.' }, { status: 400 });
      if (op && verifyPassword(old_password, String(op.password || ''))) {
        op.password = hashPassword(String(new_password).trim());

        await saveDb(db);

        return NextResponse.json({ success: true });
      }

      return NextResponse.json(
        { error: 'رمز عبور فعلی اشتباه است' },
        { status: 400 }
      );
    }

    if (body.action === 'reset_all_bookings') {
      return NextResponse.json({
        success: false,
        error: 'پاک‌کردن دسته‌جمعی نوبت‌ها غیرفعال است تا سوابق مالی و پیگیری‌ها حفظ شوند. نوبت‌ها را به‌صورت جداگانه لغو کنید.'
      }, { status: 409 });
    }

    /* =========================================
       پرداخت تیکارت (بدون ارسال اعلان قبل از پرداخت)
    ========================================= */
    if (body.action === 'request_card_payment') {
      const releaseLock = await acquireReservationLock();
      if (!releaseLock) return NextResponse.json({ success: false, error: 'در حال ثبت رزرو دیگری هستیم؛ چند لحظه بعد دوباره تلاش کنید.' }, { status: 409 });
      try {
        db = await getDb();
        const {
          operator_id,
          date,
          start_time,
          total_duration,
          customer_name,
          customer_phone,
          services,
          discount_code,
          amount,
          booking_id
        } = body;

        const opId = Number(operator_id);
        const op = (db.operators || []).find(
          (o: any) => Number(o.id) === opId && ['barber', 'operator'].includes(String(o.role || '').toLowerCase())
        );
        if (!op) return NextResponse.json({ success: false, error: 'آرایشگر انتخاب‌شده معتبر نیست.' }, { status: 400 });

        const serviceTitles = Array.isArray(services) ? services.map((x: any) => String(x)) : [];
        const selectedServices = (db.services || []).filter((s: any) => Number(s.operator_id) === opId && serviceTitles.includes(String(s.title)));
        if (!serviceTitles.length || selectedServices.length !== serviceTitles.length || new Set(serviceTitles).size !== serviceTitles.length) {
          return NextResponse.json({ success: false, error: 'فهرست خدمات معتبر نیست.' }, { status: 400 });
        }
        const expectedDuration = selectedServices.reduce((sum: number, s: any) => sum + Number(s.duration || 30), 0);
        const subtotal = selectedServices.reduce((sum: number, s: any) => sum + Number(s.price || 0), 0);
        if (Number(total_duration) !== expectedDuration) return NextResponse.json({ success: false, error: 'مدت‌زمان خدمات با اطلاعات ثبت‌شده مطابقت ندارد.' }, { status: 400 });

        let expectedAmount = subtotal;
        let discount = null as any;
        if (discount_code) {
          discount = (db.discounts || []).find((d: any) => String(d.code || '').toUpperCase() === String(discount_code).toUpperCase() && d.active !== false && (!d.operator_id || Number(d.operator_id) === opId));
          if (!discount) return NextResponse.json({ success: false, error: 'کد تخفیف معتبر نیست.' }, { status: 400 });
          const discountAmount = discount.type === 'fixed' ? Math.min(subtotal, Number(discount.value || 0)) : Math.round(subtotal * Number(discount.value || discount.percent || 0) / 100);
          expectedAmount = Math.max(0, subtotal - discountAmount);
        }
        if (!Number.isSafeInteger(Number(amount)) || Number(amount) !== expectedAmount || expectedAmount < 1000) {
          return NextResponse.json({ success: false, error: 'مبلغ رزرو با تعرفه و تخفیف معتبر مطابقت ندارد.' }, { status: 400 });
        }
        if (!/^\d{4}\/\d{2}\/\d{2}$/.test(String(date || '')) || !/^\d{2}:\d{2}$/.test(String(start_time || '')) || !/^09\d{9}$/.test(String(customer_phone || '').replace(/[\s-]/g, '')) || String(customer_name || '').trim().length < 3) {
          return NextResponse.json({ success: false, error: 'اطلاعات تاریخ، ساعت یا مشتری معتبر نیست.' }, { status: 400 });
        }
        const reqStartMins = timeToMins(start_time);
        if (reqStartMins < 0 || reqStartMins >= 1440 || reqStartMins % 30 !== 0 || reqStartMins + expectedDuration > 1440) return NextResponse.json({ success: false, error: 'ساعت انتخابی معتبر نیست.' }, { status: 400 });
        const todayParts = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
        const todayDate = `${todayParts.find((p: any) => p.type === 'year')?.value}/${todayParts.find((p: any) => p.type === 'month')?.value}/${todayParts.find((p: any) => p.type === 'day')?.value}`;
        if (date < todayDate) return NextResponse.json({ success: false, error: 'تاریخ گذشته قابل رزرو نیست.' }, { status: 400 });
        if (date === todayDate) { const nowParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()); const nowMins = Number(nowParts.find((p: any) => p.type === 'hour')?.value || 0) * 60 + Number(nowParts.find((p: any) => p.type === 'minute')?.value || 0); if (reqStartMins <= nowMins + Number(op.min_advance_hours || 0) * 60) return NextResponse.json({ success: false, error: 'زمان انتخابی با حداقل فاصله رزرو آرایشگر مطابقت ندارد.' }, { status: 409 }); }
        const reqEndMins = reqStartMins + expectedDuration;
        const reqEndTime = minsToTime(reqEndMins);
        const isOff = (db.off_days || []).some((d: any) => Number(d.operator_id) === opId && d.date === date);
        const inShift = (db.intervals || []).some((it: any) => Number(it.operator_id) === opId && it.date === date && reqStartMins >= timeToMins(it.start_time) && reqEndMins <= timeToMins(it.end_time));
        // Pending invoices do not own a slot. Multiple customers may reach payment;
        // the first server-verified successful payment wins the slot in /api/payment.
        // Only confirmed/paid bookings block creation of another invoice.
        const activeBookings = (db.bookings || []).filter((b: any) =>
          String(b.payment_status || '').toUpperCase() === 'PAID' &&
          String(b.status || '').toUpperCase() === 'CONFIRMED' &&
          !b.is_test &&
          !['CANCELLED', 'CANCELED'].includes(String(b.status || '').toUpperCase())
        );
        const conflict = activeBookings.some((b: any) =>
          Number(b.operator_id) === opId && b.date === date &&
          reqStartMins < timeToMins(b.end_time || minsToTime(timeToMins(b.start_time) + Number(b.duration || 30))) &&
          timeToMins(b.start_time) < reqEndMins
        );
        if (isOff || !inShift || conflict) return NextResponse.json({ success: false, error: 'این ساعت در برنامه آرایشگر آزاد نیست؛ لطفاً زمان دیگری انتخاب کنید.' }, { status: 409 });
        if ((db.bookings || []).some((b: any) => String(b.id) === String(booking_id))) return NextResponse.json({ success: false, error: 'شناسه رزرو تکراری است؛ دوباره تلاش کنید.' }, { status: 409 });
        const barberName = op.name || 'آرایشگر';
        const normalizedCustomerPhone = normalizeIranPhone(customer_phone);
        const linkedCustomerChatId = String((db.customer_bale_links || []).find((x: any) => normalizeIranPhone(x.phone) === normalizedCustomerPhone)?.chat_id || '');

        const pendingBooking: any = {
          id: booking_id,
          operator_id: opId,
          operator_name: barberName,
          date,
          start_time,
          end_time: reqEndTime,
          duration: Number(total_duration),
          customer_name,
          customer_phone: normalizedCustomerPhone,
          customer_chat_id: linkedCustomerChatId,
          services: selectedServices.map((s: any) => s.title),
          discount_applied: discount?.code || null,
          amount: expectedAmount,
          payment_status: 'PENDING_PAYMENT',
          notification_status: 'none',
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
          customer_access_token: randomBytes(24).toString('hex')
        };

        db.bookings = db.bookings || [];
        db.bookings.unshift(pendingBooking);

        await saveDb(db);

        const tcartApiKey =
          db.salon_info?.tcart_api_key ||
          process.env.TCART_API_KEY ||
          '';

        if (!tcartApiKey) {
          db.bookings = (db.bookings || []).filter((b: any) => String(b.id) !== String(booking_id));
          await saveDb(db);
          return NextResponse.json({ success: false, error: 'کلید API تیکارت تنظیم نشده است.' }, { status: 503 });
        }

        const baseUrl = String(process.env.NEXT_PUBLIC_SITE_URL || 'https://alef-barber.vercel.app').replace(/\/$/, '');

        try {
          const tcartRes = await fetch(
            'https://tcartt.com/api/v1/invoices',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${tcartApiKey}`,
                'Accept': 'application/json'
              },
              body: JSON.stringify({
                amount_toman: Number(amount),
                title: `رزرو نوبت سالن الف - ${barberName}`,
                external_order_id: booking_id,
                buyer_ref: customer_phone,
                return_url: `${baseUrl}/?payment_status=success&booking_id=${booking_id}`,
                callback_url: `${baseUrl}/api/payment`,
                expires_minutes: 5
              })
            }
          );

          const tcartData = await tcartRes.json();

          if (tcartRes.ok && tcartData?.payment_url && tcartData?.invoice_id) {
            pendingBooking.tcart_invoice_id = String(tcartData.invoice_id);
            pendingBooking.payment_url = String(tcartData.payment_url);
            pendingBooking.ref_id = tcartData.tracking_code;

            await saveDb(db);

            return NextResponse.json({
              success: true,
              invoice_id: tcartData.invoice_id,
              access_token: pendingBooking.customer_access_token,
              tracking_code: tcartData.tracking_code,
              expires_at: pendingBooking.expires_at,
              unique_amount_toman: tcartData.unique_amount_toman,
              card_number: tcartData.card_number_formatted,
              card_holder: tcartData.card_holder,
              bank_name: tcartData.bank_name
            });
          } else {
            db.bookings = (db.bookings || []).filter((b: any) => String(b.id) !== String(booking_id));
            await saveDb(db);
            return NextResponse.json({
              success: false,
              error: tcartData.error || 'خطا در صدور فاکتور در تیکارت'
            }, { status: 502 });
          }
        } catch (err: any) {
          db.bookings = (db.bookings || []).filter((b: any) => String(b.id) !== String(booking_id));
          await saveDb(db);
          return NextResponse.json({
            success: false,
            error: 'خطای شبکه در اتصال به تیکارت: ' + err.message
          }, { status: 502 });
        }
      } finally { await releaseLock(); }
    }

    return NextResponse.json(
      { error: 'عملیات نامعتبر' },
      { status: 400 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: 'خطای سرور: ' + err.message },
      { status: 500 }
    );
  }
}