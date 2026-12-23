/**
 * End-to-end evals over HTTP: a new user per task, a scripted user, an independent judge.
 *   npm run eval                          both suites, in process
 *   npm run eval -- --suite intents       only the 40 published intents
 *   npm run eval -- --limit 25            the first 25 of each suite
 *   npm run eval -- --url https://...     against a deployed server
 *   npm run eval -- --write               also save evals/results/<name>.{json,md}
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createApp } from '../server/app.ts';
import { openScratchDb } from '../server/db/index.ts';
import { createServices } from '../server/services/index.ts';
import { judgeIntent, judgeScenario, violations, type EvalProfile, type ScenarioExpect, type Turn } from './judge.ts';

const { values: args } = parseArgs({ options: {
  suite: { type: 'string', default: 'all' }, limit: { type: 'string' }, url: { type: 'string' }, concurrency: { type: 'string' },
  write: { type: 'boolean', default: false }, name: { type: 'string' },
} });

interface Task { id: string; suite: 'intents' | 'held-out'; group: string; profile: EvalProfile; first: string; script: string[] | null; judge: (turns: Turn[]) => string[] }
interface Result { id: string; suite: Task['suite']; group: string; request: string; passed: boolean; failures: string[]; violations: string[]; turns: Turn[] }

const load = <T>(path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
const limit = Number(args.limit ?? Infinity);
const intents: Task[] = load<{ id: number; profile: EvalProfile; text: string; expect: Record<string, unknown> }[]>('../data/intents.json').slice(0, limit).map((i) => ({
  id: `i${String(i.id).padStart(2, '0')}`, suite: 'intents', group: Object.keys(i.expect).at(-1)!, profile: i.profile, first: i.text, script: null, judge: (t) => judgeIntent(i.expect, t, i.profile),
}));
const heldOut: Task[] = load<{ id: string; group: string; profile: EvalProfile; turns: string[]; expect: ScenarioExpect }[]>('./scenarios.json').slice(0, limit).map((s) => ({
  id: s.id, suite: 'held-out', group: s.group, profile: s.profile, first: s.turns[0]!, script: s.turns.slice(1), judge: (t) => judgeScenario(s.expect, t),
}));
const tasks = [...(args.suite !== 'held-out' ? intents : []), ...(args.suite !== 'intents' ? heldOut : [])];

type Fetch = (path: string, init: RequestInit) => Promise<Response>;
async function connect(): Promise<Fetch> {
  if (args.url) { const base = args.url.replace(/\/$/, ''); return (path, init) => fetch(`${base}${path}`, init); }
  const app = createApp(createServices(await openScratchDb()));
  return async (path, init) => app.request(path, init);
}
const request = await connect();
const post = (path: string, body: unknown, token?: string) =>
  request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });

async function speak(token: string, user: string): Promise<Turn> {
  const started = performance.now();
  const body = await (await post('/api/chat', { message: user }, token)).text();
  const ms = Math.round(performance.now() - started);
  const event = body.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)) as Record<string, any>).at(-1);
  if (event?.type !== 'done') throw new Error(event?.message ?? `no answer: ${body.slice(0, 200)}`);
  const r = event.result;
  const items = (list: any[]) => list.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity }));
  return {
    user, reply: r.reply, outcome: r.outcome, brain: r.brain, fell_back: r.fell_back, ms, tools: r.trace.map((s: any) => s.tool), options: r.options.length,
    previewTotal: r.preview?.cart.total ?? null, needsSecond: r.preview?.requires_second_confirmation ?? false, cart: items(r.cart.items),
    order: r.order && { id: r.order.order_id, total: r.order.total, address: r.order.delivery_address, items: items(r.order.items) },
    tokens: r.usage.input_tokens + r.usage.output_tokens, cost: r.usage.cost_usd,
  };
}

/** For the published intents: a cooperative user who picks the first option and says yes, at most four times. */
const cooperate = (last: Turn): string | null =>
  last.order ? null : last.previewTotal !== null || last.outcome === 'asked_again' ? 'yes' : last.options > 0 ? 'the first one' : null;

async function run(task: Task): Promise<Result> {
  const turns: Turn[] = [];
  let failures: string[] = [];
  try {
    const { token } = (await (await post('/api/eval/token', task.profile)).json()) as { token: string };
    turns.push(await speak(token, task.first));
    if (task.script) for (const text of task.script) turns.push(await speak(token, text));
    else for (let i = 0; i < 4; i += 1) { const next = cooperate(turns.at(-1)!); if (!next) break; turns.push(await speak(token, next)); }
    failures = task.judge(turns);
  } catch (error) { failures = [`crashed: ${(error as Error).message}`]; }
  const broken = turns.length > 0 ? violations(task.profile, turns) : [];
  return { id: task.id, suite: task.suite, group: task.group, request: task.first, passed: failures.length === 0 && broken.length === 0, failures, violations: broken, turns };
}

const health = (await (await request('/healthz', { method: 'GET' })).json()) as { genie: string };
const started = Date.now();
const queue = [...tasks];
const results: Result[] = [];
const workers = Number(args.concurrency ?? (health.genie === 'planner' ? 2 : 1));
await Promise.all(Array.from({ length: workers }, async () => { for (let task = queue.shift(); task; task = queue.shift()) results.push(await run(task)); }));
results.sort((a, b) => a.id.localeCompare(b.id));

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;
function summary(list: Result[]) {
  const turns = list.flatMap((r) => r.turns);
  const times = turns.map((t) => t.ms).sort((a, b) => a - b);
  const total = (pick: (t: Turn) => number) => turns.reduce((n, t) => n + pick(t), 0);
  return {
    tasks: list.length, passed: list.filter((r) => r.passed).length, violations: list.reduce((n, r) => n + r.violations.length, 0),
    tool_calls_per_task: total((t) => t.tools.length) / list.length, turns_per_task: turns.length / list.length,
    latency_ms_p50: percentile(times, 0.5), latency_ms_p95: percentile(times, 0.95),
    tokens_per_task: total((t) => t.tokens) / list.length, cost_usd_per_task: total((t) => t.cost) / list.length,
    turns_by_model: turns.filter((t) => t.brain === 'llm').length, fallback_turns: turns.filter((t) => t.fell_back).length,
  };
}
const suites = (['intents', 'held-out'] as const).filter((s) => results.some((r) => r.suite === s));
const lines = [
  `Brain: ${health.genie}. ${tasks.length} tasks in ${((Date.now() - started) / 1000).toFixed(1)} s on ${new Date().toISOString().slice(0, 10)}.`, '',
  '| Suite | Task success | Constraint violations | Tool calls per task | Turn latency p50 / p95 | Tokens per task | Cost per task |', '|---|---|---|---|---|---|---|',
  ...suites.map((s) => { const m = summary(results.filter((r) => r.suite === s)); return `| ${s} | ${m.passed}/${m.tasks} (${Math.round((100 * m.passed) / m.tasks)}%) | ${m.violations} | ${m.tool_calls_per_task.toFixed(1)} | ${m.latency_ms_p50} / ${m.latency_ms_p95} ms | ${Math.round(m.tokens_per_task)} | $${m.cost_usd_per_task.toFixed(4)} |`; }), '',
];
const all = summary(results);
if (all.turns_by_model + all.fallback_turns > 0) lines.push(`Turns answered by the model: ${all.turns_by_model}. Turns handed to the planner after a model failure: ${all.fallback_turns}.`, '');
const failed = results.filter((r) => !r.passed);
lines.push(failed.length > 0 ? 'Failures:' : 'No failures.', ...failed.map((r) => `- ${r.id} (${r.group}) "${r.request}": ${[...r.failures, ...r.violations.map((v) => `VIOLATION ${v}`)].join('; ')}`));
console.log(lines.join('\n'));

if (args.write) {
  const name = args.name ?? health.genie.replace(/[^a-z0-9.]+/gi, '-');
  mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
  writeFileSync(new URL(`./results/${name}.md`, import.meta.url), `${lines.join('\n')}\n`);
  writeFileSync(new URL(`./results/${name}.json`, import.meta.url), `${JSON.stringify({ brain: health.genie, suites: Object.fromEntries(suites.map((s) => [s, summary(results.filter((r) => r.suite === s))])), results }, null, 1)}\n`);
}
process.exit(all.violations > 0 ? 1 : 0);
