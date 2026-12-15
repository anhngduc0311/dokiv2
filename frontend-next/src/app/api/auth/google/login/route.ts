import { NextResponse } from 'next/server';
import { SITE_URL } from '@/lib/seo';

export function GET(request: Request) {
  const login = new URL('/dang-nhap', SITE_URL);
  const returnUrl = new URL(request.url).searchParams.get('returnUrl');
  if (returnUrl) login.searchParams.set('returnUrl', returnUrl);
  return NextResponse.redirect(login);
}
