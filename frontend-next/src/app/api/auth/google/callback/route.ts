import { NextResponse } from 'next/server';
import { SITE_URL } from '@/lib/seo';

export function GET() {
  return NextResponse.redirect(new URL('/dang-nhap', SITE_URL));
}
