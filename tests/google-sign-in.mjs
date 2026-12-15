import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../frontend-next/package.json', import.meta.url));
const ts = require('typescript');
const { NextRequest, NextResponse } = require('next/server');
const origin = 'https://dokitruyen.com';
const nonce = 'test-browser-nonce';
const user = { Id: 'reader-1', Email: 'reader@gmail.com', Name: 'Reader', Role: 'reader', IsBanned: false };
let profile;
let existing;
let linked;
let verifies = 0;
const deps = {
  'node:crypto': require('node:crypto'),
  'next/server': { NextResponse },
  'google-auth-library': { OAuth2Client: class {
    async verifyIdToken({ audience }) {
      assert.equal(audience, 'test-client');
      verifies++;
      return { getPayload: () => profile };
    }
  } },
  '@/lib/auth': { createSession: ({ id, role }) => ({ token: 'test-session', user: { id, role } }) },
  '@/lib/db': { ensureDbInitialized: async () => {}, sql: async strings => {
    const query = strings.join('');
    if (query.includes('WHERE "GoogleSubject"')) return linked ? [linked] : [];
    if (query.includes('WHERE "Email"')) return existing ? [existing] : [];
    if (query.includes('UPDATE "Users"') || query.includes('INSERT INTO "Users"')) return [linked = user];
    return [];
  } },
  '@/lib/google-sign-in': { googleClientId: () => 'test-client', googleNonceCookie: 'doki_google_nonce', googleNonceOptions: { path: '/api/auth/google' } },
  '@/lib/seo': { SITE_URL: origin },
};
const source = readFileSync(new URL('../frontend-next/src/app/api/auth/google/route.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const module = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputText)(name => deps[name], module, module.exports);
const { POST } = module.exports;

function submit(from = origin, cookie = nonce) {
  return POST(new NextRequest(`${origin}/api/auth/google`, {
    method: 'POST', headers: { origin: from, cookie: `doki_google_nonce=${cookie}`, 'content-type': 'application/json' },
    body: JSON.stringify({ credential: 'test-google-credential' }),
  }));
}

profile = { sub: 'google-reader', email: user.Email, email_verified: true, nonce };
assert.equal((await submit('https://elsewhere.example')).status, 403);
assert.equal(verifies, 0);
assert.equal((await submit(origin, 'other-nonce')).status, 401);
existing = { ...user, Role: 'superadmin' };
assert.equal((await submit()).status, 409);
existing = { ...user, IsBanned: true };
assert.equal((await submit()).status, 403);
existing = user;
const authenticated = await submit();
assert.equal(authenticated.status, 200);
assert.equal((await authenticated.json()).user.id, user.Id);
assert.match(authenticated.headers.get('set-cookie'), /Max-Age=0/);
linked = { ...user, IsBanned: true };
assert.equal((await submit()).status, 403);
console.log('Google sign-in verifies origin, nonce, account linking and account status');
