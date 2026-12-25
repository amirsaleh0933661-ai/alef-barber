import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.env.SMOKE_PORT || 3187);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], { stdio: 'ignore', env: { ...process.env, NODE_ENV: 'development', PORT: String(port), AUTH_SECRET: 'smoke-test-only-auth-secret', CRON_SECRET: 'smoke-test-only-cron-secret' } });

async function request(path, init) {
  return fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10000) });
}

try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error(`Next.js exited early (${server.exitCode})`);
    try {
      const response = await request('/api/booking');
      if (response.ok) { ready = true; break; }
    } catch {}
    await delay(1000);
  }
  if (!ready) throw new Error('Production server did not become ready in 60 seconds');

  const bookingResponse = await request('/api/booking');
  const booking = await bookingResponse.json();
  if (!bookingResponse.ok || !Array.isArray(booking.operators) || !Array.isArray(booking.bookings)) {
    throw new Error('Public booking API returned an invalid response');
  }
  const serialized = JSON.stringify(booking);
  for (const secretKey of ['tcart_api_key', 'tcart_callback_secret', 'bale_bot_token', 'customer_bale_links', 'customer_access_token', 'customer_chat_id']) {
    if (serialized.includes(`"${secretKey}"`)) throw new Error(`Public API leaked a protected field: ${secretKey}`);
  }

  const authResponse = await request('/api/auth');
  if (authResponse.status !== 401) throw new Error(`Unauthenticated auth endpoint should return 401, got ${authResponse.status}`);

  const cronResponse = await request('/api/cron/appointment-reminders');
  if (cronResponse.status !== 401) throw new Error(`Cron endpoint should reject missing authorization, got ${cronResponse.status}`);

  const webhookFailure = await request('/api/bale/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ update_id: 987654321 })
  });
  if (webhookFailure.status !== 503) throw new Error(`Webhook processing failures must be retryable (503), got ${webhookFailure.status}`);

  const webhookSource = await readFile(new URL('../app/api/bale/webhook/route.ts', import.meta.url), 'utf8');
  const bookingSource = await readFile(new URL('../app/api/booking/route.ts', import.meta.url), 'utf8');
  if (webhookSource.includes('db.bookings.splice') || /db\.bookings\s*=\s*\[\]/.test(bookingSource)) {
    throw new Error('Booking history must not be deleted by a reset or cancellation command');
  }

  const protectedResponse = await request('/api/booking', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'send_test_payment_notification', operator_id: 1, test_request_id: 'smoke-test' })
  });
  if (protectedResponse.status !== 401) throw new Error(`Protected owner action should return 401 without a session, got ${protectedResponse.status}`);

  console.log('API smoke tests passed: public booking API, credential redaction, auth guard, cron guard, owner-action guard, retryable Bale webhook, booking-history retention.');
} finally {
  server.kill('SIGTERM');
}