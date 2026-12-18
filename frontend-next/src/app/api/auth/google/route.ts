import { randomUUID } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { NextRequest, NextResponse } from 'next/server';
import { createSession } from '@/lib/auth';
import { sql, ensureDbInitialized } from '@/lib/db';
import { googleClientId, googleNonceCookie, googleNonceOptions } from '@/lib/google-sign-in';
import { SITE_URL } from '@/lib/seo';

const google = new OAuth2Client();

export async function POST(req: NextRequest) {
  const clientId = googleClientId();
  if (!clientId) return NextResponse.json({ message: 'Đăng nhập Google chưa được cấu hình.' }, { status: 503 });
  const nonce = req.cookies.get(googleNonceCookie)?.value;
  const origin = req.headers.get('origin');
  const extraOrigins = (process.env.GOOGLE_ALLOWED_ORIGINS || '').split(',').map(value => value.trim());
  if (!nonce || !origin || (origin !== SITE_URL && !extraOrigins.includes(origin))) {
    return NextResponse.json({ message: 'Phiên đăng nhập Google đã hết hạn. Hãy tải lại trang.' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const credential = body?.credential || body?.Credential;
  if (typeof credential !== 'string' || credential.length > 8192) {
    return NextResponse.json({ message: 'Thông tin đăng nhập Google không hợp lệ.' }, { status: 400 });
  }
  const ticket = await google.verifyIdToken({ idToken: credential, audience: clientId }).catch(() => null);
  const profile = ticket?.getPayload();
  const email = profile?.email?.trim().toLowerCase();
  if (!profile?.sub || profile.nonce !== nonce || profile.email_verified !== true || !email || email.length > 254) {
    return NextResponse.json({ message: 'Không xác thực được tài khoản Google. Hãy tải lại trang và thử lại.' }, { status: 401 });
  }

  try {
    await ensureDbInitialized();
    const subject = profile.sub;
    const name = profile.name?.trim().slice(0, 60) || email.split('@')[0].slice(0, 60);
    let [user] = await sql`SELECT * FROM "Users" WHERE "GoogleSubject" = ${subject} LIMIT 1`;
    if (!user) {
      const [existing] = await sql`SELECT * FROM "Users" WHERE "Email" = ${email} LIMIT 1`;
      if (existing?.IsBanned) return NextResponse.json({ message: 'Tài khoản của bạn đã bị tạm khóa.' }, { status: 403 });
      const googleOwnsEmail = email.endsWith('@gmail.com') || Boolean(profile.hd);
      if (existing && !existing.GoogleSubject && existing.Role === 'reader' && googleOwnsEmail) {
        [user] = await sql`UPDATE "Users" SET "GoogleSubject" = ${subject}
          WHERE "Id" = ${existing.Id} AND "GoogleSubject" IS NULL AND "Role" = 'reader' AND NOT "IsBanned"
          RETURNING *`;
      } else if (!existing) {
        [user] = await sql`INSERT INTO "Users" ("Id", "Email", "Name", "PasswordHash", "GoogleSubject", "Role", "Coins", "CreatedAt")
          VALUES (${randomUUID()}, ${email}, ${name}, '', ${subject}, 'reader', 0, CURRENT_TIMESTAMP)
          ON CONFLICT DO NOTHING RETURNING *`;
        if (user) {
          await sql`INSERT INTO "Notifications" ("Id", "UserId", "ActorName", "MangaTitle", "Type", "Message", "CreatedAt")
            VALUES (${randomUUID()}, ${user.Id}, 'DokiTruyen', 'Hệ thống DokiTruyen', 'welcome',
            ${'Chào mừng ' + name + ' đã đến với DokiTruyen!'}, CURRENT_TIMESTAMP)`.catch(() => {});
        }
      }
      if (!user) [user] = await sql`SELECT * FROM "Users" WHERE "GoogleSubject" = ${subject} LIMIT 1`;
      if (!user) return NextResponse.json({ message: 'Email này đã có tài khoản. Hãy dùng phương thức đăng nhập ban đầu.' }, { status: 409 });
    }

    if (user.IsBanned) return NextResponse.json({ message: 'Tài khoản của bạn đã bị tạm khóa.' }, { status: 403 });

    const adminEmail = process.env.GOOGLE_ADMIN_EMAIL?.trim().toLowerCase();
    if (email === adminEmail && email.endsWith('@gmail.com')) {
      [user] = await sql`UPDATE "Users"
        SET "Role" = CASE WHEN "Role" = 'superadmin' THEN 'superadmin' ELSE 'admin' END,
            "PasswordVersion" = COALESCE("PasswordVersion", 0) +
              CASE WHEN "Role" NOT IN ('admin', 'superadmin') OR COALESCE("PasswordHash", '') <> '' THEN 1 ELSE 0 END,
            "PasswordHash" = ''
        WHERE "Id" = ${user.Id} AND "GoogleSubject" = ${subject} AND "Email" = ${email} AND NOT "IsBanned"
        RETURNING *`;
      if (!user) return NextResponse.json({ message: 'Không thể cấp quyền quản trị cho tài khoản này.' }, { status: 403 });
    }

    const response = NextResponse.json(createSession({
      id: user.Id, email: user.Email, name: user.Name, role: user.Role,
      coins: Number(user.Coins || 0), passwordHash: user.PasswordHash,
      passwordVersion: Number(user.PasswordVersion ?? 0),
    }), { headers: { 'Cache-Control': 'no-store' } });
    response.cookies.set(googleNonceCookie, '', { ...googleNonceOptions, maxAge: 0 });
    return response;
  } catch (error) {
    console.error('Google sign-in could not create a session', error instanceof Error ? error.name : 'UnknownError');
    return NextResponse.json({ message: 'Chưa thể hoàn tất đăng nhập Google. Vui lòng thử lại.' }, { status: 500 });
  }
}
