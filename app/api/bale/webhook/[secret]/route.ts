import { NextResponse } from 'next/server';
import { GET as healthCheck, POST as webhookHandler } from '../route';

export async function GET() {
  return healthCheck();
}

export async function POST(
  request: Request,
  context: { params: Promise<{ secret: string }> }
) {
  const expected = String(process.env.BALE_WEBHOOK_SECRET || '').trim();
  const { secret } = await context.params;
  if (!expected || secret.length !== expected.length || secret !== expected) {
    return NextResponse.json({ ok: false }, { status: 404 });
  }

  const headers = new Headers(request.headers);
  headers.set('x-bot-api-secret-token', expected);
  const forwarded = new Request(request.url, {
    method: request.method,
    headers,
    body: await request.arrayBuffer()
  });
  return webhookHandler(forwarded);
}
