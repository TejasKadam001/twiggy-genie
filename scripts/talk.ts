/**
 * Talk to Genie from a terminal, against a throwaway in-memory database.
 *   node --env-file-if-exists=.env scripts/talk.ts '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}' "something spicy under 300" "make it two" "yes"
 */
import { createApp } from '../server/app.ts';
import { openScratchDb } from '../server/db/index.ts';
import type { GenieEvent } from '../server/genie/state.ts';
import { createServices } from '../server/services/index.ts';

const [profile = '{"diet":"veg","city":"Bengaluru"}', ...messages] = process.argv.slice(2);
const app = createApp(createServices(await openScratchDb()));
const json = { 'content-type': 'application/json' };
const { token } = (await (await app.request('/api/eval/token', { method: 'POST', headers: json, body: profile })).json()) as { token: string };

for (const message of messages) {
  console.log(`\n> ${message}`);
  const response = await app.request('/api/chat', { method: 'POST', headers: { ...json, authorization: `Bearer ${token}` }, body: JSON.stringify({ message }) });
  for (const line of (await response.text()).split('\n')) {
    if (!line.startsWith('data:')) continue;
    const event = JSON.parse(line.slice(5)) as GenieEvent;
    if (event.type === 'error') console.log('  error:', event.message);
    if (event.type !== 'done') continue;
    for (const step of event.result.trace) console.log(`  [${step.ok ? 'ok' : 'refused'}] ${step.tool} ${JSON.stringify(step.args)} -> ${step.summary}`);
    console.log(`  Genie (${event.result.brain}, ${event.result.outcome}): ${event.result.reply}`);
    for (const [i, o] of event.result.options.entries()) console.log(`    ${i + 1}. ${o.label}, ${o.detail}${o.price ? `, ₹${o.price}` : ''}`);
  }
}
process.exit(0);
