const env = process.env;

const number = (name: string, fallback: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
};

const port = number('PORT', 8787);

export const config = {
  port,
  production: env.NODE_ENV === 'production',
  /** Each request may reach a different, short-lived instance, so nothing can be pushed from memory. */
  serverless: env.SERVERLESS === 'true',
  /** Empty means embedded Postgres (PGlite), stored in DATA_DIR. */
  databaseUrl: env.DATABASE_URL ?? '',
  dataDir: env.DATA_DIR ?? '.data/pg',
  /** Public origin. Used for OAuth metadata, share links and the cookie origin check. */
  publicUrl: (env.PUBLIC_URL ?? env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
  confirmationTtlMs: number('CONFIRMATION_TTL_SECONDS', 600) * 1000,
  /** Real milliseconds that stand for one simulated minute. 60000 is real time. */
  simMinuteMs: number('SIM_MINUTE_MS', 3000),
  /** Off by default: the dataset names is_open as the authority. */
  enforceOpenHours: env.ENFORCE_OPEN_HOURS === 'true',
  evalTokensEnabled: env.EVAL_TOKENS !== 'off',
  weatherEnabled: env.WEATHER !== 'off',
  llm: {
    provider: env.LLM_PROVIDER ?? '',
    apiKey: env.LLM_API_KEY ?? '',
    model: env.LLM_MODEL ?? '',
    baseUrl: env.LLM_BASE_URL ?? '',
    timeoutMs: number('LLM_TIMEOUT_MS', 30_000),
    inputPricePerMTok: number('LLM_INPUT_PRICE', 0),
    outputPricePerMTok: number('LLM_OUTPUT_PRICE', 0),
  },
};
