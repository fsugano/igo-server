/**
 * Turns two-step login off for someone who lost both their phone and their recovery codes:
 * npm run reset-totp -w @igo/server -- <username>
 * Confirm who is asking first. They are logged out everywhere and can set it up again.
 */
import { loadConfig } from './config.js';
import { createDb, migrate } from './db.js';
import { Users } from './users.js';

const [username] = process.argv.slice(2);
if (!username) {
  console.error('usage: npm run reset-totp -w @igo/server -- <username>');
  process.exit(1);
}
const db = createDb(loadConfig().databaseUrl);
await migrate(db);
const users = new Users(db);
const u = await users.byName(username);
if (u) {
  await users.disableTotp(u.id);
  await db.query('DELETE FROM sessions WHERE user_id = $1', [u.id]);
}
console.log(u ? `${u.username}: two-step login turned off` : `no such user: ${username}`);
await db.end();
process.exit(u ? 0 : 1);
