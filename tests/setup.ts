import { openScratchDb } from '../server/db/index.ts';

/** Builds the cached database once, before the test files start in parallel. */
export default async function setup() {
  await (await openScratchDb()).close();
}
