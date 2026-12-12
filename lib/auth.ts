import { createHmac, timingSafeEqual } from 'crypto';

export const OPERATOR_COOKIE = 'alef_operator_session';
export type OperatorSession = { operatorId: number; role: 'developer' | 'barber'; exp: number };

function signature(value: string, secret: string) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export function createOperatorToken(payload: OperatorSession, secret: string) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${signature(encoded, secret)}`;
}

export function readOperatorToken(request: Request, secret: string): OperatorSession | null {
  if (!secret) return null;
  const cookie = request.headers.get('cookie') || '';
  const value = cookie.split(';').map(x => x.trim()).find(x => x.startsWith(`${OPERATOR_COOKIE}=`))?.slice(OPERATOR_COOKIE.length + 1);
  if (!value) return null;
  const [encoded, received] = value.split('.');
  if (!encoded || !received) return null;
  const expected = signature(encoded, secret);
  const a = Buffer.from(received); const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as OperatorSession;
    if (!Number.isFinite(payload.operatorId) || !Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    if (!['developer', 'barber'].includes(payload.role)) return null;
    return payload;
  } catch { return null; }
}

export function safeOperator(operator: Record<string, any>) {
  const { password: _password, ...safe } = operator;
  return safe;
}

export function operatorCookie(token: string, maxAge = 60 * 60 * 8) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${OPERATOR_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
