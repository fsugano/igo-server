import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb, migrate } from '../src/db.js';
import { base32Encode, codeFor, matchStep, stepAt } from '../src/totp.js';
import { Users } from '../src/users.js';

describe('TOTP (RFC 6238)', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC test vectors (last 6 digits)', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(codeFor(secret, stepAt(59_000))).toBe('287082');
    expect(codeFor(secret, stepAt(1111111109_000))).toBe('081804');
    expect(codeFor(secret, stepAt(2000000000_000))).toBe('279037');
  });
  it('allows one step of clock drift either way, not more', () => {
    const now = 1_700_000_000_000;
    const s = stepAt(now);
    expect(matchStep(secret, codeFor(secret, s - 1), now)).toBe(s - 1);
    expect(matchStep(secret, codeFor(secret, s + 1), now)).toBe(s + 1);
    expect(matchStep(secret, codeFor(secret, s - 2), now)).toBeNull();
    expect(matchStep(secret, 'abcdef', now)).toBeNull();
  });
});

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/igo_test';
const db = createDb(url);
let base = '';
let close: () => Promise<void>;

beforeAll(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const config = { ...loadConfig({}), databaseUrl: url, uploadDir: mkdtempSync(join(tmpdir(), 'igo-uploads-')), staffTotp: true };
  const { app } = await buildApp(config, db, { engines: [], authPerMinute: 100 });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  close = async () => {
    await app.close();
    await db.end();
  };
});
afterAll(() => close());

async function call(path: string, body?: unknown, cookie?: string) {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie')?.split(';')[0];
  return { status: res.status, body: await res.json(), cookie: setCookie };
}

describe('two-step login', () => {
  it('guards the operator pages, then logs in with a code or a recovery code', async () => {
    const reg = await call('/api/auth/register', { username: 'boss', password: 'password123', rank: '5k' });
    await new Users(db).setRole('boss', 'admin');
    const other = await call('/api/auth/login', { username: 'boss', password: 'password123' });

    // An admin without two-step login cannot use the operator pages.
    expect((await call('/api/admin/news', undefined, reg.cookie)).body.error).toBe('totp_required');
    expect((await call('/api/me', undefined, reg.cookie)).body.account).toMatchObject({ role: 'admin', totp: false, totpRequired: true });

    // Setting up asks for the password again.
    expect((await call('/api/me/totp/setup', { password: 'wrong' }, reg.cookie)).body.error).toBe('bad_password');
    const setup = await call('/api/me/totp/setup', { password: 'password123' }, reg.cookie);
    expect(setup.body.uri).toContain('otpauth://totp/');
    const secret: string = setup.body.secret;
    expect((await call('/api/me/totp/enable', { code: '000000' }, reg.cookie)).body.error).toBe('bad_code');
    const on = await call('/api/me/totp/enable', { code: codeFor(secret, stepAt(Date.now())) }, reg.cookie);
    expect(on.body.recoveryCodes).toHaveLength(10);
    expect(on.body.account.totp).toBe(true);

    // The operator pages open; the other session (from before) was logged out.
    expect((await call('/api/admin/news', undefined, reg.cookie)).status).toBe(200);
    expect((await call('/api/me', undefined, other.cookie)).body.user).toBeNull();

    // Logging in now takes a second step.
    const first = await call('/api/auth/login', { username: 'boss', password: 'password123' });
    expect(first.body).toMatchObject({ secondFactor: true });
    expect(first.cookie).toBeUndefined();
    expect((await call('/api/auth/totp', { ticket: first.body.ticket, code: '123456' })).body.error).toBe('bad_code');
    // The code used to turn it on cannot be used again (the next step's code works).
    const next = codeFor(secret, stepAt(Date.now()) + 1);
    const done = await call('/api/auth/totp', { ticket: first.body.ticket, code: next });
    expect(done.status).toBe(200);
    expect(done.cookie).toBeTruthy();
    // The ticket is used up, and so is the code.
    expect((await call('/api/auth/totp', { ticket: first.body.ticket, code: next })).body.error).toBe('login_expired');
    const again = await call('/api/auth/login', { username: 'boss', password: 'password123' });
    expect((await call('/api/auth/totp', { ticket: again.body.ticket, code: next })).body.error).toBe('bad_code');

    // A recovery code works once.
    const rc: string = on.body.recoveryCodes[0];
    const viaRecovery = await call('/api/auth/totp', { ticket: again.body.ticket, code: rc.toUpperCase() });
    expect(viaRecovery.status).toBe(200);
    expect(viaRecovery.body.recoveryCodesLeft).toBe(9);
    const third = await call('/api/auth/login', { username: 'boss', password: 'password123' });
    expect((await call('/api/auth/totp', { ticket: third.body.ticket, code: rc })).body.error).toBe('bad_code');
  });

  it('gives up on a login after five wrong codes', async () => {
    await call('/api/auth/register', { username: 'guessed', password: 'password123', rank: '5k' });
    const users = new Users(db);
    const u = (await users.byName('guessed'))!;
    await users.startTotp(u.id);
    const pending = (await db.query('SELECT totp_pending FROM users WHERE id = $1', [u.id])).rows[0].totp_pending;
    expect(await users.confirmTotp(u.id, codeFor(pending, stepAt(Date.now())))).toHaveLength(10);
    const login = await call('/api/auth/login', { username: 'guessed', password: 'password123' });
    for (let i = 0; i < 4; i++) expect((await call('/api/auth/totp', { ticket: login.body.ticket, code: '000000' })).body.error).toBe('bad_code');
    expect((await call('/api/auth/totp', { ticket: login.body.ticket, code: '000000' })).body.error).toBe('login_expired');
  });
});
