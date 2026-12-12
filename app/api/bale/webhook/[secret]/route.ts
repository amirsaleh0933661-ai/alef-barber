import { NextResponse } from 'next/server';

// The public, non-secret webhook endpoint is intentionally disabled.
// Incoming Bale updates must use /api/bale/webhook/<secret> instead.
function notFound() {
  return NextResponse.json({ ok: false }, { status: 404 });
}

export async function GET() {
  return notFound();
}

export async function POST() {
  return notFound();
}
