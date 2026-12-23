import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import type { Dish, Restaurant } from '../domain/types.ts';

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(work: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const here = (path: string) => new URL(path, import.meta.url);

/** Embedded Postgres: zero setup for development, tests and evals. Pass nothing for in-memory. */
async function openEmbedded(dataDir?: string): Promise<Db> {
  if (dataDir) await mkdir(dataDir, { recursive: true });
  const lite = await PGlite.create(dataDir ? { dataDir } : {});
  await lite.exec(await readFile(here('./schema.sql'), 'utf8'));
  return wrap(lite);
}

const wrap = (lite: PGlite): Db => ({
    query: async <T>(sql: string, params: unknown[] = []) => (await lite.query<T>(sql, params)).rows,
    tx: (work) => lite.transaction((t) =>
      work({ query: async <T>(sql: string, params: unknown[] = []) => (await t.query<T>(sql, params)).rows })) as never,
    close: () => lite.close(),
});

async function openServer(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', (error) => console.error('postgres pool error', error.message));
  await pool.query(await readFile(here('./schema.sql'), 'utf8'));
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    async tx(work) {
      const client = await pool.connect();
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
    close: () => pool.end(),
  };
}

export async function openDb(options: { url?: string; dataDir?: string } = {}): Promise<Db> {
  const db = options.url ? await openServer(options.url) : await openEmbedded(options.dataDir);
  await seed(db);
  return db;
}

const load = async <T>(file: string): Promise<T> => JSON.parse(await readFile(here(`../../data/${file}`), 'utf8')) as T;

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
  const inputs = await Promise.all(['./schema.sql', './index.ts', '../../data/restaurants.json', '../../data/dishes.json'].map((f) => readFile(here(f))));
  const hash = createHash('sha256');
  for (const input of inputs) hash.update(input);
  const folder = here('../../node_modules/.cache/twiggy/');
  const file = new URL(`${hash.digest('hex').slice(0, 16)}.tar`, folder);
  const cached = await readFile(file).catch(() => null);
  if (cached) return wrap(await PGlite.create({ loadDataDir: new Blob([cached]) }));

  const lite = await PGlite.create();
  await lite.exec(await readFile(here('./schema.sql'), 'utf8'));
  await seed(wrap(lite));
  await mkdir(folder, { recursive: true });
  // Written aside and renamed, so a parallel run never reads half a file.
  const partial = new URL(`${process.pid}.partial`, folder);
  await writeFile(partial, Buffer.from(await (await lite.dumpDataDir('none')).arrayBuffer()));
  await rename(partial, file);
  return wrap(lite);
}
