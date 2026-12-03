import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';

const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl =
  process.env.STORAGE_URL ||
  process.env.REDIS_URL ||
  process.env.KV_URL;

let redisClient: Redis | null = null;

function getRedis(): Redis | null {
  if (!redisClient && redisUrl) {
    try {
      redisClient = new Redis(redisUrl, {
        maxRetriesPerRequest: 2,
        connectTimeout: 5000
      });
    } catch (e) {
      console.error('Redis initialization error:', e);
    }
  }

  return redisClient;
}

async function getDb() {
  const client = getRedis();

  if (client) {
    try {
      const cached = await client.get('alef_barber_db');
      if (cached) return JSON.parse(cached);
    } catch (err) {
      console.error('Redis read error:', err);
    }
  }

  try {
    if (fs.existsSync(dbPath)) {
      return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    }
  } catch (e) {
    console.error('Database read error:', e);
  }

  return { bookings: [], operators: [], salon_info: {} };
}

async function saveDb(data: any) {
  const client = getRedis();

  if (client) {
    try {
      await client.set('alef_barber_db', JSON.stringify(data));
      return;
    } catch (err) {
      console.error('Redis save error:', err);
    }
  }

  try {
    fs.writeFileSync(
      dbPath,
      JSON.stringify(data, null, 2),
      'utf8'
    );
  } catch (e) {
    console.error('Database save error:', e);
  }
}

// ارسال اعلان پرداخت موفق به چت‌آیدی اختصاصی آرایشگر
async function sendBaleNotification(db: any, booking: any) {
  try {
    const token = String(
      db?.salon_info?.bale_bot_token || ''
    ).trim();

    const operator = (db.operators || []).find(
      (o: any) =>
        Number(o.id) === Number(booking.operator_id)
    );

    const chatId = String(
      operator?.bale_chat_id || ''
    ).trim();

    if (!token || !chatId) {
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

    console.log(
      `Bale notification sent for booking ${booking.id}`
    );

    return true;

  } catch (error) {
    console.error('Bale notification error:', error);
    return false;
  }
}

// قطعی کردن نوبت و ارسال اعلان فقط در اولین تأیید موفق
async function confirmBooking(db: any, booking: any, refId?: string) {
  const wasAlreadyPaid = booking.payment_status === 'PAID';

  booking.payment_status = 'PAID';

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

  return {
    booking,
    wasAlreadyPaid
  };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const { searchParams } = url;

  const bookingId =
    searchParams.get('booking_id') ||
    searchParams.get('order_id') ||
    searchParams.get('external_order_id');

  const status = searchParams.get('status');

  const refId =
    searchParams.get('ref_id') ||
    searchParams.get('tracking_code') ||
    searchParams.get('transaction_id');

  const baseUrl = url.origin;

  if (status === 'failed' || status === 'canceled') {
    return NextResponse.redirect(
      `${baseUrl}/?payment_status=canceled`
    );
  }

  const db = await getDb();

  const booking = (db.bookings || []).find((b: any) =>
    (bookingId && String(b.id) === String(bookingId)) ||
    (refId && String(b.ref_id) === String(refId)) ||
    (
      bookingId &&
      b.id &&
      String(b.id).includes(String(bookingId))
    )
  );

  if (!booking) {
    const pendingBooking = (db.bookings || []).find(
      (b: any) => b.payment_status === 'PENDING_PAYMENT'
    );

    if (pendingBooking) {
      await confirmBooking(db, pendingBooking, refId ?? undefined);

      return NextResponse.redirect(
        `${baseUrl}/?payment_status=success&booking_id=${pendingBooking.id}&ref_id=${pendingBooking.ref_id}`
      );
    }

    return NextResponse.redirect(
      `${baseUrl}/?payment_status=not_found`
    );
  }

  await confirmBooking(db, booking, refId ?? undefined);

  return NextResponse.redirect(
    `${baseUrl}/?payment_status=success&booking_id=${booking.id}&ref_id=${booking.ref_id}`
  );
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const db = await getDb();

    const targetBooking = (db.bookings || []).find((b: any) =>
      (body.booking_id && String(b.id) === String(body.booking_id)) ||
      (body.external_order_id && String(b.id) === String(body.external_order_id)) ||
      (
        body.tracking_code &&
        String(b.ref_id) === String(body.tracking_code)
      ) ||
      (
        body.ref_id &&
        String(b.ref_id) === String(body.ref_id)
      )
    );

    if (!targetBooking) {
      return NextResponse.json(
        { error: 'سفارشی یافت نشد.' },
        { status: 404 }
      );
    }

    await confirmBooking(
      db,
      targetBooking,
      body.ref_id || body.tracking_code || undefined
    );

    return NextResponse.json({
      success: true,
      message: 'تراکنش با موفقیت تایید و نوبت قطعی شد.'
    });

  } catch (err: any) {
    console.error('Payment callback error:', err);

    return NextResponse.json(
      { error: err.message },
      { status: 500 }
    );
  }
}