import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { PublicUser, Role, levelFor, rankLabel } from '@igo/shared';
import type { Db } from './db.js';
import { hashRecoveryCode, matchStep, newRecoveryCodes, newSecret } from './totp.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface UserRow {
  id: string;
  username: string;
  rating: number;
  games_played: number;
  plan: string;
  /** Engine id for computer players, null for people. */
  bot: string | null;
  role: Role;
  /** Consents to appearing by name in videos the operators publish. */
  allow_recording: boolean;
  display_name: string | null;
  display_name_changed_at: Date | null;
  declared_rank: string | null;
  avatar_id: string | null;
  games_completed: number;
}

/**
 * Columns read for a user. The password hash is left out: it is read only when checking a password (Users.credentials),
 * so it cannot slip into a reply by mistake.
 */
export const USER_COLUMNS =
  'id, username, rating, games_played, plan, bot, role, allow_recording, display_name, display_name_changed_at, declared_rank, avatar_id, games_completed';

/** A user's row as JSON for joins (e.g. `${userJson('b')} AS b`), without the password hash. */
export const userJson = (alias: string) =>
  `json_build_object(${USER_COLUMNS.split(', ')
    .map((c) => `'${c}', ${alias}.${c}`)
    .join(', ')})`;

export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: String(u.id),
    username: u.username,
    rating: Math.round(u.rating),
    rank: rankLabel(u.rating),
    gamesPlayed: u.games_played,
    premium: u.plan === 'premium',
    bot: !!u.bot,
    displayName: u.display_name || u.username,
    avatarUrl: avatarUrl(u.avatar_id),
    level: levelFor(u.games_completed ?? 0),
  };
}

/** Where a picture is served. The id is random and new for each upload, so the files can be cached for good. */
export const avatarUrl = (id: string | null, size: 256 | 64 = 256) => (id ? `/avatars/${id}-${size}.webp` : null);

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [algo, saltB64, keyB64] = stored.split('$');
  if (algo !== 'scrypt') return false;
  const key = Buffer.from(keyB64, 'base64');
  const got = await scrypt(pw, Buffer.from(saltB64, 'base64'), key.length);
  return timingSafeEqual(key, got);
}

let dummy: Promise<string> | null = null;
/** A hash of a random password, compared against when a login names no existing user. */
export const dummyHash = () => (dummy ??= hashPassword(randomBytes(16).toString('hex')));

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export class Users {
  constructor(private db: Db) {}

  async create(username: string, password: string, rating: number, declaredRank: string | null = null): Promise<UserRow | 'taken'> {
    const hash = await hashPassword(password);
    const r = await this.db.query<UserRow>(
      `INSERT INTO users (username, password_hash, rating, declared_rank) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING RETURNING ${USER_COLUMNS}`,
      [username, hash, rating, declaredRank],
    );
    return r.rows[0] ?? 'taken';
  }

  /** Creates or updates the account a computer player plays under. Its password hash matches nothing. */
  async ensureBot(username: string, engineId: string, rating: number): Promise<UserRow> {
    const r = await this.db.query<UserRow>(
      `INSERT INTO users (username, password_hash, rating, bot) VALUES ($1, '!', $2, $3)
       ON CONFLICT (lower(username)) DO UPDATE SET bot = EXCLUDED.bot, rating = EXCLUDED.rating, password_hash = '!'
       RETURNING ${USER_COLUMNS}`,
      [username, rating, engineId],
    );
    return r.rows[0];
  }

  async byName(username: string): Promise<UserRow | null> {
    const r = await this.db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE lower(username) = lower($1)`, [username]);
    return r.rows[0] ?? null;
  }

  /** The user and their password hash, for checking a login. */
  async credentials(username: string): Promise<{ user: UserRow; passwordHash: string; banned: boolean } | null> {
    const r = await this.db.query<UserRow & { password_hash: string; banned_at: Date | null }>(
      `SELECT ${USER_COLUMNS}, password_hash, banned_at FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL`,
      [username],
    );
    const row = r.rows[0];
    if (!row) return null;
    const { password_hash, banned_at, ...user } = row;
    return { user, passwordHash: password_hash, banned: !!banned_at };
  }

  /** The password hash of a user, for confirming a step such as leaving. */
  async passwordHash(id: string): Promise<string | null> {
    const r = await this.db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL', [id]);
    return r.rows[0]?.password_hash ?? null;
  }

  /**
   * Leaving: the games stay (the opponents keep their records) but nothing personal does. The name becomes
   * "退会したユーザー", the login name is freed, and picture, messages, follows, blocks and sessions are removed.
   * Returns the picture id, for removing its files.
   */
  async deleteAccount(id: string): Promise<string | null> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query<{ avatar_id: string | null }>('SELECT avatar_id FROM users WHERE id = $1 FOR UPDATE', [id]);
      await client.query(
        `UPDATE users SET username = 'deleted_' || id, display_name = '退会したユーザー', password_hash = '!', avatar_id = NULL,
           declared_rank = NULL, allow_recording = false, deleted_at = now(),
           totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL, totp_enabled_at = NULL,
           email = NULL, email_verified_at = NULL
         WHERE id = $1`,
        [id],
      );
      for (const q of [
        'DELETE FROM sessions WHERE user_id = $1',
        'DELETE FROM email_tokens WHERE user_id = $1',
        'DELETE FROM follows WHERE follower_id = $1 OR followee_id = $1',
        'DELETE FROM blocks WHERE blocker_id = $1 OR blocked_id = $1',
        'DELETE FROM direct_messages WHERE from_id = $1 OR to_id = $1',
        'DELETE FROM lobby_messages WHERE user_id = $1',
      ]) {
        await client.query(q, [id]);
      }
      await client.query('COMMIT');
      return r.rows[0]?.avatar_id ?? null;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  /** Suspends (or restores) an account. A suspended one is logged out everywhere and cannot log in. */
  async setBanned(id: string, banned: boolean): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE users SET banned_at = ${banned ? 'now()' : 'NULL'} WHERE id = $1 AND bot IS NULL AND role <> 'admin'`,
      [id],
    );
    if (banned) await this.db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    return !!r.rowCount;
  }

  async byId(id: string): Promise<UserRow | null> {
    const r = await this.db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
    return r.rows[0] ?? null;
  }

  async createSession(userId: string, days: number): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.db.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`,
      [hashToken(token), userId, days],
    );
    return token;
  }

  async bySession(token: string | undefined): Promise<UserRow | null> {
    if (!token) return null;
    const r = await this.db.query<UserRow>(
      `SELECT ${USER_COLUMNS.split(', ').map((c) => `u.${c}`).join(', ')} FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.deleted_at IS NULL AND u.banned_at IS NULL`,
      [hashToken(token)],
    );
    return r.rows[0] ?? null;
  }

  // ---- Email ----

  /** The confirmed address, and one waiting to be confirmed (the latest unexpired link). */
  async emailState(id: string): Promise<{ email: string | null; pending: string | null }> {
    const r = await this.db.query<{ email: string | null; pending: string | null }>(
      `SELECT u.email, (SELECT t.email FROM email_tokens t WHERE t.user_id = u.id AND t.purpose = 'verify' AND t.used_at IS NULL
                         AND t.expires_at > now() ORDER BY t.created_at DESC LIMIT 1) AS pending
       FROM users u WHERE u.id = $1`,
      [id],
    );
    const row = r.rows[0];
    return { email: row?.email ?? null, pending: row?.pending && row.pending !== row.email ? row.pending : null };
  }

  async emailVerified(id: string): Promise<boolean> {
    const r = await this.db.query('SELECT 1 FROM users WHERE id = $1 AND email IS NOT NULL', [id]);
    return !!r.rowCount;
  }

  /** Whether another account already confirmed this address. */
  async emailTaken(email: string, exceptId?: string): Promise<boolean> {
    const r = await this.db.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2', [email, exceptId ?? '0']);
    return !!r.rowCount;
  }

  /** A new one-time link; earlier unused ones for the same purpose stop working. */
  async createEmailToken(userId: string, purpose: 'verify' | 'reset', email: string, minutes: number): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.db.query('UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL', [userId, purpose]);
    await this.db.query(
      `INSERT INTO email_tokens (token_hash, user_id, purpose, email, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
      [hashToken(token), userId, purpose, email, minutes],
    );
    return token;
  }

  /** Uses up a link. Returns its user and address, or null if unknown, used or expired. */
  async useEmailToken(token: string, purpose: 'verify' | 'reset'): Promise<{ userId: string; email: string } | null> {
    const r = await this.db.query<{ user_id: string; email: string }>(
      `UPDATE email_tokens SET used_at = now()
       WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now() RETURNING user_id, email`,
      [hashToken(token), purpose],
    );
    const row = r.rows[0];
    return row ? { userId: String(row.user_id), email: row.email } : null;
  }

  /** Confirms an address from its link. */
  async confirmEmail(token: string): Promise<{ userId: string } | 'invalid' | 'email_taken'> {
    const t = await this.useEmailToken(token, 'verify');
    if (!t) return 'invalid';
    if (await this.emailTaken(t.email, t.userId)) return 'email_taken';
    const r = await this.db.query('UPDATE users SET email = $2, email_verified_at = now() WHERE id = $1 AND deleted_at IS NULL', [t.userId, t.email]);
    return r.rowCount ? { userId: t.userId } : 'invalid';
  }

  /** The person a confirmed address belongs to, for resetting a password. */
  async byEmail(email: string): Promise<UserRow | null> {
    const r = await this.db.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL AND banned_at IS NULL AND bot IS NULL`,
      [email],
    );
    return r.rows[0] ?? null;
  }

  async setPassword(id: string, password: string): Promise<void> {
    await this.db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await hashPassword(password)]);
  }

  async deleteSessions(userId: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  }

  // ---- Two-step login (TOTP) ----

  async totpEnabled(id: string): Promise<boolean> {
    const r = await this.db.query('SELECT 1 FROM users WHERE id = $1 AND totp_secret IS NOT NULL', [id]);
    return !!r.rowCount;
  }

  /** Starts setting up: a new secret, kept aside until a code from it is confirmed. */
  async startTotp(id: string): Promise<string> {
    const secret = newSecret();
    await this.db.query('UPDATE users SET totp_pending = $2 WHERE id = $1', [id, secret]);
    return secret;
  }

  /**
   * Turns two-step login on once a code from the new secret matches. Returns the recovery codes (shown once),
   * or null for a wrong code.
   */
  async confirmTotp(id: string, code: string, now = Date.now()): Promise<string[] | null> {
    const r = await this.db.query<{ totp_pending: string | null }>('SELECT totp_pending FROM users WHERE id = $1', [id]);
    const pending = r.rows[0]?.totp_pending;
    const step = pending ? matchStep(pending, code, now) : null;
    if (!pending || step === null) return null;
    const codes = newRecoveryCodes();
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const u = await client.query(
        `UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = $3, totp_enabled_at = now()
         WHERE id = $1 AND totp_pending = $2`,
        [id, pending, step],
      );
      if (!u.rowCount) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query('DELETE FROM totp_recovery_codes WHERE user_id = $1', [id]);
      for (const c of codes) await client.query('INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [id, hashRecoveryCode(c)]);
      await client.query('COMMIT');
      return codes;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * Checks a code from the app, or one of the recovery codes (each works once).
   * A code from the app is accepted once only: a step not newer than the last one is refused.
   */
  async checkSecondFactor(id: string, input: string, now = Date.now()): Promise<'ok' | 'recovery' | 'bad'> {
    const code = input.trim();
    if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
      const r = await this.db.query<{ totp_secret: string | null }>('SELECT totp_secret FROM users WHERE id = $1', [id]);
      const secret = r.rows[0]?.totp_secret;
      const step = secret ? matchStep(secret, code.replace(/\s/g, ''), now) : null;
      if (step === null) return 'bad';
      const u = await this.db.query(
        'UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)',
        [id, step],
      );
      return u.rowCount ? 'ok' : 'bad';
    }
    const u = await this.db.query(
      'UPDATE totp_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL',
      [id, hashRecoveryCode(code)],
    );
    return u.rowCount ? 'recovery' : 'bad';
  }

  async recoveryCodesLeft(id: string): Promise<number> {
    const r = await this.db.query<{ n: string }>('SELECT count(*) AS n FROM totp_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [id]);
    return Number(r.rows[0].n);
  }

  /** Turns two-step login off (also used by the reset command when the phone and the codes are both lost). */
  async disableTotp(id: string): Promise<void> {
    await this.db.query(
      'UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL, totp_enabled_at = NULL WHERE id = $1',
      [id],
    );
    await this.db.query('DELETE FROM totp_recovery_codes WHERE user_id = $1', [id]);
  }

  /** Logs out everywhere but here, e.g. once two-step login is turned on. */
  async deleteOtherSessions(userId: string, keepToken: string | undefined): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, keepToken ? hashToken(keepToken) : '']);
  }

  async setRole(username: string, role: Role): Promise<UserRow | null> {
    const r = await this.db.query<UserRow>(`UPDATE users SET role = $2 WHERE lower(username) = lower($1) AND bot IS NULL RETURNING ${USER_COLUMNS}`, [
      username,
      role,
    ]);
    return r.rows[0] ?? null;
  }

  async setAllowRecording(id: string, allow: boolean): Promise<void> {
    await this.db.query('UPDATE users SET allow_recording = $2 WHERE id = $1', [id, allow]);
  }

  /** Changes the nickname, at most once a day. Returns the row, or an error code. */
  async setDisplayName(id: string, name: string): Promise<UserRow | string> {
    const r = await this.db.query<UserRow>(
      `UPDATE users SET display_name = $2, display_name_changed_at = now()
       WHERE id = $1 AND (display_name_changed_at IS NULL OR display_name_changed_at < now() - interval '1 day')
       RETURNING ${USER_COLUMNS}`,
      [id, name],
    );
    return r.rows[0] ?? 'display_name_cooldown';
  }

  /**
   * Changes the declared rank. While the person has played fewer than `freeGames` rated games, the rating is set to
   * the rank's; after that only the label changes (so nobody can declare low and keep beating weaker players).
   */
  async setDeclaredRank(id: string, rank: string, rating: number, freeGames: number): Promise<UserRow | null> {
    const r = await this.db.query<UserRow>(
      `UPDATE users SET declared_rank = $2, rating = CASE WHEN games_played < $4 THEN $3 ELSE rating END
       WHERE id = $1 RETURNING ${USER_COLUMNS}`,
      [id, rank, rating, freeGames],
    );
    return r.rows[0] ?? null;
  }

  /** Sets the picture id (null removes it). Returns the previous id, for removing its files. */
  async setAvatar(id: string, avatarId: string | null): Promise<string | null> {
    const r = await this.db.query<{ old: string | null }>(
      `UPDATE users u SET avatar_id = $2 FROM (SELECT avatar_id AS old FROM users WHERE id = $1 FOR UPDATE) o
       WHERE u.id = $1 RETURNING o.old`,
      [id, avatarId],
    );
    return r.rows[0]?.old ?? null;
  }

  /** Removes expired sessions. Returns how many were removed. */
  async deleteExpiredSessions(): Promise<number> {
    const r = await this.db.query('DELETE FROM sessions WHERE expires_at <= now()');
    return r.rowCount ?? 0;
  }

  async deleteSession(token: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  }
}
