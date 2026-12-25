import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import { createOperatorToken, operatorCookie, OPERATOR_COOKIE, readOperatorToken, safeOperator } from '@/lib/auth';
import { hashPassword, isPasswordHash, verifyPassword } from '@/lib/password';
import { normalizeDbVersion, saveVersionedDb } from '@/lib/db-version';

export const runtime = 'nodejs';
const DB_KEY = 'alef_barber_db';
const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl = process.env.STORAGE_URL || process.env.REDIS_URL || process.env.KV_URL;
let client: Redis | null = null;
function getRedis() { if (!client && redisUrl) client = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000, lazyConnect: true }); return client; }
async function getDb() {
  const r = getRedis();
  if (r) { if (r.status === 'wait') await r.connect(); const raw = await r.get(DB_KEY); if (raw) return normalizeDbVersion(JSON.parse(raw)); }
  if (!r && process.env.NODE_ENV === 'production') throw new Error('Redis is required for production data storage.');
  if (fs.existsSync(dbPath)) return normalizeDbVersion(JSON.parse(fs.readFileSync(dbPath, 'utf8')));
  return normalizeDbVersion({ operators: [], salon_info: {} });
}
async function saveDb(data: any) {
  const r = getRedis();
  if (r) {
    if (r.status === 'wait') await r.connect();
    await saveVersionedDb(r, DB_KEY, data);
    return;
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Redis is required for production data storage.');
  data._version = Number(data._version || 0) + 1;
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), 'utf8');
}
const localLoginAttempts = new Map<string, { count: number; expiresAt: number }>();
function loginAttemptKey(request: Request, username: string) {
  const forwarded = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown';
  const ip = forwarded.split(',')[0].trim().slice(0, 80);
  return `alef_login_attempt:${ip}:${username.slice(0, 80)}`;
}
async function isLoginRateLimited(request: Request, username: string) {
  const key = loginAttemptKey(request, username);
  const r = getRedis();
  if (r) {
    try {
      if (r.status === 'wait') await r.connect();
      const count = await r.incr(key);
      if (count === 1) await r.expire(key, 15 * 60);
      return count > 8;
    } catch (error) {
      console.error('Login rate limit Redis unavailable:', error);
      if (process.env.NODE_ENV === 'production') throw new Error('Login protection storage is unavailable.');
    }
  }
  if (!r && process.env.NODE_ENV === 'production') throw new Error('Login protection storage is not configured.');
  const now = Date.now();
  const current = localLoginAttempts.get(key);
  if (!current || current.expiresAt <= now) {
    localLoginAttempts.set(key, { count: 1, expiresAt: now + 15 * 60 * 1000 });
    return false;
  }
  current.count += 1;
  if (localLoginAttempts.size > 2000) {
    for (const [k, value] of localLoginAttempts) if (value.expiresAt <= now) localLoginAttempts.delete(k);
  }
  return current.count > 8;
}
async function clearLoginAttempts(request: Request, username: string) {
  const key = loginAttemptKey(request, username);
  localLoginAttempts.delete(key);
  const r = getRedis();
  if (r) {
    try {
      if (r.status === 'wait') await r.connect();
      await r.del(key);
    } catch (error) {
      console.error('Login rate limit reset failed:', error);
    }
  }
}
function roleOf(op: any): 'developer' | 'barber' {
  return op?.role === 'developer' || op?.role === 'owner' || String(op?.username || '').toLowerCase() === 'admin' || Number(op?.id) === 99 ? 'developer' : 'barber';
}
function secret() { return String(process.env.AUTH_SECRET || '').trim(); }

export async function GET(request: Request) {
  const key = secret();
  if (!key) return NextResponse.json({ authenticated: false, error: 'AUTH_SECRET تنظیم نشده است.' }, { status: 503 });
  const session = readOperatorToken(request, key);
  if (!session) return NextResponse.json({ authenticated: false }, { status: 401 });
  const db = await getDb();
  let operator = (db.operators || []).find((x: any) => Number(x.id) === session.operatorId);
  if (!operator && session.operatorId === 99 && process.env.SITE_OWNER_USERNAME) {
    operator = { id: 99, name: 'مدیر کل', username: process.env.SITE_OWNER_USERNAME, role: 'developer' };
  }
  if (!operator) return NextResponse.json({ authenticated: false }, { status: 401, headers: { 'Set-Cookie': operatorCookie('', 0) } });
  const role = roleOf(operator);
  return NextResponse.json({ authenticated: true, operator: { ...safeOperator(operator), role } });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const key = secret();
    if (!key) return NextResponse.json({ success: false, error: 'AUTH_SECRET تنظیم نشده است.' }, { status: 503 });
    if (body.action === 'logout') return NextResponse.json({ success: true }, { headers: { 'Set-Cookie': operatorCookie('', 0) } });
    if (body.action !== 'login') return NextResponse.json({ success: false }, { status: 400 });
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '').trim();
    if (!username || !password) return NextResponse.json({ success: false, error: 'نام کاربری و رمز عبور الزامی است.' }, { status: 400 });
    if (await isLoginRateLimited(request, username)) return NextResponse.json({ success: false, error: 'تعداد تلاش‌های ورود بیش از حد مجاز است. ۱۵ دقیقه دیگر دوباره تلاش کنید.' }, { status: 429 });

    const configuredOwner = String(process.env.SITE_OWNER_USERNAME || '').trim().toLowerCase();
    const configuredPassword = String(process.env.SITE_OWNER_PASSWORD || '');
    let operator: any;
    if (configuredOwner && username === configuredOwner && password === configuredPassword) {
      operator = { id: 99, name: 'مدیر کل', username: configuredOwner, role: 'developer' };
    } else {
      const db = await getDb();
      operator = (db.operators || []).find((x: any) => String(x.username || '').toLowerCase() === username);
      if (!operator || !verifyPassword(password, String(operator.password || ''))) operator = undefined;
      else if (!isPasswordHash(String(operator.password || ''))) {
        operator.password = hashPassword(password);
        await saveDb(db);
      }
    }
    if (!operator) return NextResponse.json({ success: false, error: 'نام کاربری یا رمز عبور اشتباه است.' }, { status: 401 });
    await clearLoginAttempts(request, username);
    const role = roleOf(operator);
    const token = createOperatorToken({ operatorId: Number(operator.id), role, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 8 }, key);
    return NextResponse.json({ success: true, operator: { ...safeOperator(operator), role } }, { headers: { 'Set-Cookie': operatorCookie(token) } });
  } catch (error: any) {
    console.error('Operator auth error:', error);
    return NextResponse.json({ success: false, error: 'سرویس ورود موقتاً در دسترس نیست.' }, { status: 503 });
  }
}
