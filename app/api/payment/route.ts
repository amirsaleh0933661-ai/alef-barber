import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import { normalizeDbVersion, saveVersionedDb } from '@/lib/db-version';
import { verifyTcartSignature, getTcartInvoice } from '@/lib/tcart';

const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl =
  process.env.STORAGE_URL ||
  process.env.REDIS_URL ||
  process.env.KV_URL;

let redisClient: Redis | null = null;

function getRedis(): Redis | null {
  if (!redisClient && redisUrl) {
    redisClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000, lazyConnect: true });
  }

  return redisClient;
}

async function getDb() {
  const client = getRedis();

  if (client) {
    try {
      const cached = await client.get('alef_barber_db');
      if (cached) return normalizeDbVersion(JSON.parse(cached));
    } catch (err) {
      console.error('Redis read error:', err);
      throw new Error('اتصال به پایگاه داده برقرار نشد.');
    }
  }

  try {
    if (fs.existsSync(dbPath)) {
      return normalizeDbVersion(JSON.parse(fs.readFileSync(dbPath, 'utf8')));
    }
  } catch (e) {
    console.error('Database read error:', e);
  }

  return normalizeDbVersion({ bookings: [], operators: [], salon_info: {} });
}

async function saveDb(data: any) {
  const client = getRedis();

  if (client) {
    try {
      await saveVersionedDb(client, 'alef_barber_db', data);
      return;
    } catch (err) {
      console.error('Redis save error:', err);
      throw new Error(err instanceof Error ? err.message : 'ذخیره در پایگاه داده انجام نشد.');
    }
  }

  try {
    data._version = Number(data._version || 0) + 1;
    fs.writeFileSync(
      dbPath,
      JSON.stringify(data, null, 2),
      'utf8'
    );
  } catch (e) {
    console.error('Database save error:', e);
    throw new Error('ذخیره اطلاعات در فایل محلی انجام نشد.');
  }
}

// ارسال اعلان پرداخت موفق به چت‌آیدی اختصاصی آرایشگر
async function sendBaleNotification(db: any, booking: any) {
  try {
    const token = String(
      db?.salon_info?.bale_bot_token || process.env.BALE_BOT_TOKEN || ''
    ).trim();

    const operator = (db.operators || []).find(
      (o: any) =>
        Number(o.id) === Number(booking.operator_id)
    );

    const chatIds = [...new Set([
      String(operator?.bale_chat_id || '').trim(),
      String(process.env.BALE_OWNER_CHAT_ID || '').trim()
    ].filter(Boolean))];

    if (!token || !chatIds.length) {
      console.log(
        'Bale notification skipped: token or chat ID missing'
      );
      return false;
    }

    const message = `🔔 نوبت جدید و پرداخت موفق!

👤 مشتری: ${booking.customer_name || '-'}
📞 شماره تماس: ${booking.customer_phone || '-'}
✂️ خدمات: ${(booking.services || []).join('، ') || '-'}
💈 آرایشگر: ${operator?.name || booking.operator_name || '-'}
📅 تاریخ: ${booking.date || '-'}
⏰ ساعت: ${booking.start_time || '-'} الی ${booking.end_time || '-'}
💰 مبلغ پرداختی: ${Number(booking.amount || 0).toLocaleString('fa-IR')} تومان

✅ پرداخت با موفقیت تأیید شد.`;

    let allSent = true;
    for (const chatId of chatIds) {
      try {
        const response = await fetch(
          `https://tapi.bale.ai/bot${token}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: message }),
            signal: AbortSignal.timeout(12000)
          }
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) {
          allSent = false;
          console.error('Bale API error:', result);
        }
      } catch (error) {
        allSent = false;
        console.error('Bale notification request failed:', error);
      }
    }

    console.log(`Bale notification result for booking ${booking.id}: ${allSent}`);
    return allSent;

  } catch (error) {
    console.error('Bale notification error:', error);
    return false;
  }
}

// قطعی کردن نوبت و ارسال اعلان فقط در اولین تأیید موفق
async function confirmBooking(db: any, booking: any, refId?: string) {
  const wasAlreadyPaid = booking.payment_status === 'PAID';

  booking.payment_status = 'PAID';
  booking.status = 'CONFIRMED';
  booking.paid_at = booking.paid_at || new Date().toISOString();
  booking.confirmed_at = booking.confirmed_at || booking.paid_at;
  if (!wasAlreadyPaid && booking.discount_applied) {
    const discount = (db.discounts || []).find((d: any) => String(d.code).toUpperCase() === String(booking.discount_applied).toUpperCase());
    if (discount) discount.usage_count = Number(discount.usage_count || 0) + 1;
  }

  booking.ref_id =
    refId ||
    booking.ref_id ||
    ('TCART-' + Math.floor(10000000 + Math.random() * 90000000));

  await saveDb(db);

  // اگر قبلاً اعلان موفق ارسال شده، دوباره ارسال نکن
  if (!booking.bale_notified_at) {
    const sent = await sendBaleNotification(db, booking);

    if (sent) {
      booking.bale_notified_at = new Date().toISOString();
      await saveDb(db);
    }
  }

  if (booking.customer_chat_id && !booking.customer_bale_notified_at) {
    const token = String(db?.salon_info?.bale_bot_token || process.env.BALE_BOT_TOKEN || '').trim();
    if (token) {
      try {
        const response = await fetch(`https://tapi.bale.ai/bot${token}/sendMessage`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: booking.customer_chat_id,
            text: (() => {
              const operator = (db.operators || []).find((item: any) => Number(item.id) === Number(booking.operator_id));
              const salon = db.salon_info || {};
              const services = Array.isArray(booking.services) ? booking.services.join('، ') : String(booking.services || '-');
              const arrivalRule = `لطفاً حداقل ۱۵ دقیقه زودتر در سالن حضور داشته باشید.${salon.arrival_rule ? ` ${String(salon.arrival_rule)}` : ''}`;
              const lateRule = 'اگر زمان نوبت بگذرد و مراجعه نکنید، نوبت از دست‌رفته محسوب می‌شود و سالن تعهدی برای نگه‌داشتن آن یا جابه‌جایی نوبت‌های بعدی ندارد. برای دریافت خدمات باید با آرایشگر هماهنگ کنید و در اولین زمان خالی بعدی مراجعه کنید.';
              const address = String(salon.address || '').trim();
              const mapUrl = String(salon.map_url || '').trim();
              return `🎉 پرداخت شما با موفقیت تأیید شد؛ نوبتتان قطعی است!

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
۱) ${arrivalRule}
۲) ${lateRule}
۳) برای تغییر ساعت یا خدمات، از قبل با سالن هماهنگ کنید.
۴) کد پیگیری را تا پایان مراجعه نگه دارید.

${address ? `📍 آدرس سالن: ${address}` : ''}
${mapUrl ? `🗺 مسیر سالن: ${mapUrl}` : ''}

منتظر دیدارتان هستیم ❤️`;
            })()
          }),
          signal: AbortSignal.timeout(10000)
        });
        const result = await response.json().catch(() => ({}));
        if (response.ok && result.ok) booking.customer_bale_notified_at = new Date().toISOString();
        await saveDb(db);
      } catch (error) { console.error('Customer Bale notification failed:', error); }
    }
  }

  return {
    booking,
    wasAlreadyPaid
  };
}

export async function GET(req: Request) {
  // The return_url is a browser redirect, not proof of payment. Only a signed
  // TCart callback plus a server-side invoice status check can confirm payment.
  const url = new URL(req.url);
  const bookingId = url.searchParams.get('booking_id') || url.searchParams.get('order_id') || url.searchParams.get('external_order_id');
  const db = await getDb();
  const booking = (db.bookings || []).find((b: any) => bookingId && String(b.id) === String(bookingId));
  const state = booking?.payment_status === 'PAID' ? 'success' : 'pending';
  const site = String(process.env.NEXT_PUBLIC_SITE_URL || url.origin).replace(/\/$/, '');
  return NextResponse.redirect(`${site}/?payment_status=${state}${booking ? `&booking_id=${encodeURIComponent(String(booking.id))}` : ''}`);
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const db = await getDb();
    const callbackSecret = String(db?.salon_info?.tcart_callback_secret || process.env.TCART_CALLBACK_SECRET || '').trim();
    const signature = req.headers.get('x-resid-signature');
    if (!callbackSecret || !verifyTcartSignature(body, signature, callbackSecret)) {
      return NextResponse.json({ error: 'امضای callback تیکارت معتبر نیست.' }, { status: 401 });
    }

    const event = String(body.event || '');
    const invoiceId = String(body.invoice_id || '').trim();
    const externalOrderId = String(body.external_order_id || '').trim();
    if (event !== 'payment.confirmed' || !invoiceId || !externalOrderId || String(body.status || '').toLowerCase() !== 'paid') {
      return NextResponse.json({ error: 'رویداد پرداخت یا اطلاعات فاکتور معتبر نیست.' }, { status: 400 });
    }

    const targetBooking = (db.bookings || []).find((b: any) => String(b.id) === externalOrderId);
    if (!targetBooking || (targetBooking.tcart_invoice_id && String(targetBooking.tcart_invoice_id) !== invoiceId)) {
      return NextResponse.json({ error: 'فاکتور با نوبت ثبت‌شده مطابقت ندارد.' }, { status: 404 });
    }

    const apiKey = String(db?.salon_info?.tcart_api_key || process.env.TCART_API_KEY || '').trim();
    if (!apiKey) return NextResponse.json({ error: 'کلید API تیکارت تنظیم نشده است.' }, { status: 503 });
    const invoice = await getTcartInvoice({ apiKey, callbackSecret }, invoiceId);
    const confirmed = String(invoice.status || '').toLowerCase() === 'paid'
      && String(invoice.external_order_id || '') === String(targetBooking.id)
      && Number(invoice.base_price_toman ?? invoice.amount_toman ?? invoice.amount ?? 0) === Number(targetBooking.amount || 0);
    if (!confirmed) return NextResponse.json({ error: 'وضعیت یا مبلغ فاکتور از تیکارت تأیید نشد.' }, { status: 409 });

    await confirmBooking(db, targetBooking, String(invoice.tracking_code || body.tracking_code || targetBooking.ref_id || ''));
    return NextResponse.json({ success: true, message: 'پرداخت معتبر تأیید و نوبت قطعی شد.' });
  } catch (err: any) {
    console.error('Payment callback error:', err);
    return NextResponse.json({ error: err.message || 'خطای پردازش callback' }, { status: 500 });
  }
}
