export const googleNonceCookie = 'doki_google_nonce';
export const googleNonceOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/api/auth/google',
};

export function googleClientId() {
  return process.env.GOOGLE_CLIENT_ID?.trim() || '';
}
