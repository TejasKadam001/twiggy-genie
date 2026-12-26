import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { config } from '../config.ts';
import type { Dish, Restaurant } from '../domain/types.ts';

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(work: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** A bundled function has its files next to the working directory instead of next to this module. */
const source = fileURLToPath(new URL('../..', import.meta.url));
const root = existsSync(join(source, 'server/db/schema.sql')) ? source : process.cwd();
const here = (path: string) => join(root, path);
const embedded = async () => (await import('@electric-sql/pglite')).PGlite;

/** Embedded Postgres: zero setup for development, tests and evals. Pass nothing for in-memory. */
async function openEmbedded(dataDir?: string): Promise<Db> {
  if (dataDir) await mkdir(dataDir, { recursive: true });
  const lite = await (await embedded()).create(dataDir ? { dataDir } : {});
  await lite.exec(await readFile(here('server/db/schema.sql'), 'utf8'));
  return wrap(lite);
}

const wrap = (lite: PGlite): Db => ({
    query: async <T>(sql: string, params: unknown[] = []) => (await lite.query<T>(sql, params)).rows,
    tx: (work) => lite.transaction((t) =>
      work({ query: async <T>(sql: string, params: unknown[] = []) => (await t.query<T>(sql, params)).rows })) as never,
    close: () => lite.close(),
});

type Address = string | (() => string);

async function openServer(url: Address): Promise<Db> {
  const read = () => (typeof url === 'string' ? url : url());
  const open = () => {
    const fresh = new pg.Pool({ connectionString: address, max: config.serverless ? 4 : 10 });
    fresh.on('error', (error) => console.error('postgres pool error', error.message));
    return fresh;
  };
  let address = read();
  let current = open();
  let usedAt = Date.now();
  /** A function is frozen between requests, and its connections may be dead when it wakes. Start again after a pause. */
  const pool = () => {
    const latest = read();
    if (latest !== address || (config.serverless && Date.now() - usedAt > 20_000)) {
      address = latest;
      void current.end().catch(() => {});
      current = open();
    }
    usedAt = Date.now();
    return current;
  };
  await prepare(current);
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await pool().query(sql, params)).rows as T[],
    async tx(work) {
      const client = await pool().connect();
      try {
        await client.query('begin');
        const result = await work({ query: async <T>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[] });
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => current.end(),
  };
}

/** Applies the schema once per version. The lock keeps instances that start together from colliding. */
async function prepare(pool: pg.Pool): Promise<void> {
  const schema = await readFile(here('server/db/schema.sql'), 'utf8');
  const version = createHash('sha256').update(schema).digest('hex');
  const applied = async (q: pg.Pool | pg.PoolClient) =>
    (await q.query(`select to_regclass('schema_version') is not null as known`)).rows[0].known
    && (await q.query('select 1 from schema_version where version = $1', [version])).rows.length > 0;
  if (await applied(pool)) return;
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(8447301)');
    if (!(await applied(client))) {
      await client.query(schema);
      await client.query('create table if not exists schema_version (version text primary key, applied_at timestamptz not null default now())');
      await client.query('insert into schema_version (version) values ($1)', [version]);
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

export async function openDb(options: { url?: Address; dataDir?: string } = {}): Promise<Db> {
  const db = options.url ? await openServer(options.url) : await openEmbedded(options.dataDir);
  await seed(db);
  return db;
}

const load = async <T>(file: string): Promise<T> => JSON.parse(await readFile(here(`data/${file}`), 'utf8')) as T;

async function seed(db: Db): Promise<void> {
  const [row] = await db.query<{ n: number }>('select count(*)::int as n from dishes');
  if (row && row.n > 0) return;
  const [restaurants, dishes] = await Promise.all([load<Restaurant[]>('restaurants.json'), load<Dish[]>('dishes.json')]);
  await db.tx(async (q) => {
    await q.query(
      `insert into restaurants select * from jsonb_to_recordset($1::jsonb) as r(
         id text, name text, city text, cuisine text, description text, lat float8, lng float8,
         rating float8, open_hours text, is_open boolean, price_band int)
       on conflict (id) do nothing`, [JSON.stringify(restaurants)]);
    await q.query(
      `insert into dishes
       select id, restaurant_id, name, veg_type, jain_friendly, spice_level,
              array(select jsonb_array_elements_text(allergens)), price, prep_minutes, rating
       from jsonb_to_recordset($1::jsonb) as d(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean, spice_level int,
         allergens jsonb, price int, prep_minutes int, rating float8)
       on conflict (id) do nothing`, [JSON.stringify(dishes)]);
  });
}

/**
 * A fresh in-memory database for tests and evals. Creating a cluster takes seconds, so a seeded one is
 * cached on disk, keyed by the schema and data it was built from.
 */
export async function openScratchDb(): Promise<Db> {
  const inputs = await Promise.all(['server/db/schema.sql', 'server/db/index.ts', 'data/restaurants.json', 'data/dishes.json'].map((f) => readFile(here(f))));
  const hash = createHash('sha256');
  for (const input of inputs) hash.update(input);
  const folder = here('node_modules/.cache/twiggy');
  const file = join(folder, `${hash.digest('hex').slice(0, 16)}.tar`);
  const cached = await readFile(file).catch(() => null);
  if (cached) return wrap(await (await embedded()).create({ loadDataDir: new Blob([cached]) }));

  const lite = await (await embedded()).create();
  await lite.exec(await readFile(here('server/db/schema.sql'), 'utf8'));
  await seed(wrap(lite));
  await mkdir(folder, { recursive: true });
  // Written aside and renamed, so a parallel run never reads half a file.
  const partial = join(folder, `${process.pid}.partial`);
  await writeFile(partial, Buffer.from(await (await lite.dumpDataDir('none')).arrayBuffer()));
  await rename(partial, file);
  return wrap(lite);
}
