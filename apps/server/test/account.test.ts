import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as ioClient, Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Alerts } from '../src/alerts.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb, migrate } from '../src/db.js';
import type { Mail, Mailer } from '../src/mail.js';

describe('error notifications', () => {
  it('sends each message once per 10 minutes, and at most 20 an hour', () => {
    let t = 0;
    const posted: string[] = [];
    const a = new Alerts('https://hooks.example/x', 'test', () => t, async (_u, body) => posted.push(JSON.parse(body).text));
    expect(a.notify('db down')).toBe(true);
    expect(a.notify('db down')).toBe(false);
    t += 10 * 60_000 + 1;
    expect(a.notify('db down')).toBe(true);
    for (let i = 0; i < 30; i++) a.notify(`other ${i}`);
    expect(posted).toHaveLength(20);
    expect(posted[0]).toBe('[test] db down');
    expect(new Alerts(null).notify('x')).toBe(false);
  });
});

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/igo_test';
const db = createDb(url);
const mails: Mail[] = [];
const mailer: Mailer = { delivers: true, send: async (m) => void mails.push(m) };
let base = '';
let close: () => Promise<void>;
const sockets: Socket[] = [];

beforeAll(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const config = {
    ...loadConfig({}),
    databaseUrl: url,
    uploadDir: mkdtempSync(join(tmpdir(), 'igo-uploads-')),
    emailRequired: true,
    appUrl: 'https://igo.example',
    metricsToken: 'secret-token',
    registrationsPerIpPerDay: 4,
  };
  const { app } = await buildApp(config, db, { engines: [], authPerMinute: 100, mailer, alerts: new Alerts(null) });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  close = async () => {
    sockets.forEach((s) => s.close());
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
  return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const register = (username: string, email?: string) => call('/api/auth/register', { username, password: 'password123', rank: '5k', email });
const tokenIn = (m: Mail) => /token=([\w-]+)/.exec(m.text)![1];
const lastMailTo = (to: string) => [...mails].reverse().find((m) => m.to === to)!;

describe('email address', () => {
  it('is required, confirmed by a link, and needed for chat', async () => {
    expect((await register('nomail')).body.error).toBe('invalid_email');
    expect((await register('badmail', 'not-an-address')).body.error).toBe('invalid_email');
    const r = await register('mailer1', 'one@example.com');
    expect(r.status).toBe(200);
    const mail = lastMailTo('one@example.com');
    expect(mail.text).toContain('https://igo.example/verify-email?token=');
    expect((await call('/api/me', undefined, r.cookie)).body.account).toMatchObject({
      email: null,
      pendingEmail: 'one@example.com',
      emailRequired: true,
    });

    // Unconfirmed: no lobby chat.
    const s = ioClient(base, { extraHeaders: { cookie: r.cookie! }, transports: ['websocket'] });
    sockets.push(s);
    await new Promise<void>((ok) => s.on('connect', () => ok()));
    const emit = (ev: string, ...a: unknown[]) => new Promise<any>((ok) => (s.emit as any)(ev, ...a, ok));
    await emit('lobby:join');
    expect((await emit('lobbychat:send', 'hello')).error).toBe('email_unverified');

    expect((await call('/api/auth/verify-email', { token: tokenIn(mail) })).body).toEqual({ ok: true });
    expect((await call('/api/auth/verify-email', { token: tokenIn(mail) })).body.error).toBe('invalid_link');
    expect((await call('/api/me', undefined, r.cookie)).body.account).toMatchObject({ email: 'one@example.com', pendingEmail: null });
    expect((await emit('lobbychat:send', 'hello')).ok).toBe(true);

    // The address belongs to one account.
    expect((await register('mailer2', 'ONE@example.com')).body.error).toBe('email_taken');
  });

  it('resets a forgotten password by email, and logs out everywhere', async () => {
    const r = await register('forgetful', 'forget@example.com');
    await call('/api/auth/verify-email', { token: tokenIn(lastMailTo('forget@example.com')) });
    const before = mails.length;
    expect((await call('/api/auth/forgot', { email: 'nobody@example.com' })).body).toEqual({ ok: true });
    expect(mails.length).toBe(before);
    expect((await call('/api/auth/forgot', { email: 'Forget@example.com' })).body).toEqual({ ok: true });
    const mail = lastMailTo('Forget@example.com');
    expect(mail.text).toContain('https://igo.example/reset-password?token=');
    expect(mail.text).toContain('forgetful');

    expect((await call('/api/auth/reset', { token: tokenIn(mail), password: 'short' })).body.error).toBe('invalid_password');
    expect((await call('/api/auth/reset', { token: tokenIn(mail), password: 'newpassword1' })).body).toEqual({ ok: true });
    expect((await call('/api/auth/reset', { token: tokenIn(mail), password: 'newpassword2' })).body.error).toBe('invalid_link');
    expect((await call('/api/me', undefined, r.cookie)).body.user).toBeNull();
    expect((await call('/api/auth/login', { username: 'forgetful', password: 'password123' })).status).toBe(401);
    expect((await call('/api/auth/login', { username: 'forgetful', password: 'newpassword1' })).status).toBe(200);
  });

  it('changes the password from the settings, logging out the other devices', async () => {
    const r = await register('changer', 'old@example.com');
    const other = await call('/api/auth/login', { username: 'changer', password: 'password123' });
    await call('/api/auth/verify-email', { token: tokenIn(lastMailTo('old@example.com')) });

    expect((await call('/api/me/password', { current: 'wrong', password: 'newpassword1' }, r.cookie)).body.error).toBe('bad_password');
    expect((await call('/api/me/password', { current: 'password123', password: 'newpassword1' }, r.cookie)).body).toEqual({ ok: true });
    expect((await call('/api/me', undefined, other.cookie)).body.user).toBeNull();
    expect((await call('/api/me', undefined, r.cookie)).body.user).not.toBeNull();
    expect(lastMailTo('old@example.com').subject).toContain('パスワードが変更されました');

    expect((await call('/api/me/email', { email: 'new@example.com', password: 'password123' }, r.cookie)).body.error).toBe('bad_password');
    // The confirmation mail at sign-up was a moment ago: another one within a minute waits.
    expect((await call('/api/me/email', { email: 'new@example.com', password: 'newpassword1' }, r.cookie)).body.error).toBe('mail_cooldown');
  });

  it('limits new accounts per address per day', async () => {
    // Three accounts so far from this address (refused sign-ups do not count); four a day are allowed.
    expect((await register('fifth', 'five@example.com')).status).toBe(200);
    expect((await register('sixth', 'six@example.com')).body.error).toBe('too_many_signups');
  });
});

describe('monitoring', () => {
  it('answers the health checks and hides the numbers without the token', async () => {
    expect((await call('/api/health/ready')).body).toEqual({ ok: true });
    expect((await call('/api/metrics')).status).toBe(404);
    const res = await fetch(`${base}/api/metrics`, { headers: { authorization: 'Bearer secret-token' } });
    const m = await res.json();
    expect(m).toMatchObject({ liveGames: 0, db: { total: expect.any(Number) } });
    expect(m.eventLoopDelayMs.p99).toBeGreaterThanOrEqual(0);
  });
});
