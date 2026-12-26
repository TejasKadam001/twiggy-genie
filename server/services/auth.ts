import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { Db, Queryable } from '../db/index.ts';
import { CITY_CENTRES } from '../domain/delivery.ts';
import { normaliseAllergens } from '../domain/safety.ts';
import type { City, Diet, Profile } from '../domain/types.ts';
import { AppError } from '../errors.ts';
import { digest, newId, newSecret } from '../ids.ts';

export type TokenKind = 'session' | 'mcp' | 'oauth' | 'eval';
export interface Identity { userId: string; tokenId: string; kind: TokenKind }

const DAY = 86_400_000;
const TOKEN_LIFE: Record<TokenKind, number> = { session: 14 * DAY, mcp: 90 * DAY, oauth: 30 * DAY, eval: DAY };
const TOKEN_PREFIX: Record<TokenKind, string> = { session: 'tws', mcp: 'twm', oauth: 'two', eval: 'twe' };

const SCRYPT: ScryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const derive = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password, salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', key = ''] = stored.split(':');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64')), Buffer.from(key, 'base64'));
}

export interface ProfileInput {
  name: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  city: City;
  address_line?: string | undefined;
  lat?: number | undefined;
  lng?: number | undefined;
}

const resolveProfile = (input: ProfileInput) => {
  const centre = CITY_CENTRES[input.city];
  return {
    ...input,
    allergens: normaliseAllergens(input.allergens),
    address_line: input.address_line?.trim() || 'City centre',
    lat: input.lat ?? centre.lat,
    lng: input.lng ?? centre.lng,
  };
};

async function insertProfile(q: Queryable, userId: string, input: ProfileInput): Promise<void> {
  const p = resolveProfile(input);
  await q.query(
    `insert into profiles (user_id, name, diet, allergens, budget, city, address_line, lat, lng)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [userId, p.name, p.diet, p.allergens, p.budget, p.city, p.address_line, p.lat, p.lng]);
  await q.query('insert into carts (user_id) values ($1)', [userId]);
}

export function createAuth(db: Db) {
  async function issueToken(userId: string, kind: TokenKind, label: string) {
    const token = newSecret(TOKEN_PREFIX[kind]);
    const id = newId('tok');
    const expiresAt = new Date(Date.now() + TOKEN_LIFE[kind]);
    await db.query(
      'insert into access_tokens (id, user_id, kind, digest, label, expires_at) values ($1,$2,$3,$4,$5,$6)',
      [id, userId, kind, digest(token), label, expiresAt]);
    return { id, token, expires_at: expiresAt.toISOString() };
  }

  return {
    issueToken,

    async signUp(email: string, password: string, profile: ProfileInput) {
      const userId = newId('usr');
      const passwordHash = await hashPassword(password);
      await db.tx(async (q) => {
        const created = await q.query(
          `insert into users (id, kind, email, password_hash) values ($1,'member',$2,$3)
           on conflict (email) do nothing returning id`, [userId, email.toLowerCase().trim(), passwordHash]);
        if (created.length === 0) throw new AppError('CONFLICT', 'An account with this email already exists. Log in instead.');
        await insertProfile(q, userId, profile);
      });
      return { userId, ...(await issueToken(userId, 'session', 'Web session')) };
    },

    async logIn(email: string, password: string) {
      const [user] = await db.query<{ id: string; password_hash: string }>(
        `select id, password_hash from users where email = $1 and kind = 'member'`, [email.toLowerCase().trim()]);
      // Hash even when the account is missing, so timing does not reveal which emails exist.
      const ok = user ? await verifyPassword(password, user.password_hash) : (await hashPassword(password), false);
      if (!user || !ok) throw new AppError('UNAUTHENTICATED', 'Email or password is incorrect.');
      return { userId: user.id, ...(await issueToken(user.id, 'session', 'Web session')) };
    },

    /** Backs POST /api/eval/token: always a brand new user, never access to an existing one. */
    async createEvalUser(profile: ProfileInput, tokenKind: TokenKind = 'eval') {
      const userId = newId('usr');
      await db.tx(async (q) => {
        await q.query(`insert into users (id, kind) values ($1, 'eval')`, [userId]);
        await insertProfile(q, userId, profile);
      });
      return { userId, ...(await issueToken(userId, tokenKind, 'Evaluation token')) };
    },

    async authenticate(token: string): Promise<Identity | null> {
      const [row] = await db.query<{ id: string; user_id: string; kind: TokenKind; stale: boolean }>(
        `select id, user_id, kind, coalesce(last_used_at < now() - interval '1 minute', true) as stale from access_tokens
         where digest = $1 and revoked_at is null and expires_at > now()`, [digest(token)]);
      if (row?.stale) await db.query('update access_tokens set last_used_at = now() where id = $1', [row.id]);
      return row ? { userId: row.user_id, tokenId: row.id, kind: row.kind } : null;
    },

    listTokens: (userId: string) => db.query(
      `select id, kind, label, created_at, expires_at, last_used_at from access_tokens
       where user_id = $1 and kind in ('mcp','oauth') and revoked_at is null and expires_at > now()
       order by created_at desc`, [userId]),

    async revokeToken(userId: string, tokenId: string): Promise<void> {
      const rows = await db.query(
        'update access_tokens set revoked_at = now() where id = $1 and user_id = $2 and revoked_at is null returning id', [tokenId, userId]);
      if (rows.length === 0) throw new AppError('NOT_FOUND', 'No such token.');
    },

    async profile(userId: string, q: Queryable = db): Promise<Profile> {
      const [row] = await q.query<Profile>('select * from profiles where user_id = $1', [userId]);
      if (!row) throw new AppError('NOT_FOUND', 'Profile not found.');
      return row;
    },

    async updateProfile(userId: string, input: ProfileInput): Promise<Profile> {
      const p = resolveProfile(input);
      const [row] = await db.query<Profile>(
        `update profiles set name=$2, diet=$3, allergens=$4, budget=$5, city=$6, address_line=$7, lat=$8, lng=$9
         where user_id=$1 returning *`,
        [userId, p.name, p.diet, p.allergens, p.budget, p.city, p.address_line, p.lat, p.lng]);
      if (!row) throw new AppError('NOT_FOUND', 'Profile not found.');
      return row;
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
