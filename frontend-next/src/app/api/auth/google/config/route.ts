import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { googleClientId, googleNonceCookie, googleNonceOptions } from '@/lib/google-sign-in';

export async function GET() {
  const clientId = googleClientId();
  const nonce = clientId ? randomBytes(32).toString('base64url') : '';
  const response = NextResponse.json({ clientId, nonce }, { headers: { 'Cache-Control': 'no-store' } });
  if (nonce) response.cookies.set(googleNonceCookie, nonce, { ...googleNonceOptions, maxAge: 900 });
  return response;
}
