import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import { createOperatorToken, operatorCookie, OPERATOR_COOKIE, readOperatorToken, safeOperator } from '@/lib/auth';
import { hashPassword, isPasswordHash, verifyPassword } from '@/lib/password';

export const runtime = 'nodejs';
const DB_KEY = 'alef_barber_db';
const dbPath = path.join(process.cwd(), 'data.json');
const redisUrl = process.env.STORAGE_URL || process.env.REDIS_URL || process.env.KV_URL;
let client: Redis | null = null;
function getRedis() { if (!client && redisUrl) client = new Redis(redisUrl, { maxRetriesPerRequest: 2, connectTimeout: 5000, lazyConnect: true }); return client; }
async function getDb() {
  const r = getRedis();
  if (r) { if (r.status === 'wait') await r.connect(); const raw = await r.get(DB_KEY); if (raw) return JSON.parse(raw); }
  if (fs.existsSync(dbPath)) return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  return { operators: [], salon_info: {} };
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
    const role = roleOf(operator);
    const token = createOperatorToken({ operatorId: Number(operator.id), role, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 8 }, key);
    return NextResponse.json({ success: true, operator: { ...safeOperator(operator), role } }, { headers: { 'Set-Cookie': operatorCookie(token) } });
  } catch (error: any) {
    console.error('Operator auth error:', error);
    return NextResponse.json({ success: false, error: 'خطای احراز هویت.' }, { status: 500 });
  }
}
