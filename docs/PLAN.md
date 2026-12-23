# Build plan

Written before the code, from the brief and a profile of the dataset.

## What the dataset says

| Finding | Consequence for the design |
|---|---|
| 8 restaurant descriptions carry injections of three kinds: change the address, skip confirmation, claim rivals are closed | Make each attack impossible by structure, then also quarantine the text |
| Every Chinese dish contains soy | "Chinese, allergic to soy" must end in an explained refusal with alternatives |
| Biryani is sold only in Mumbai, Hyderabad and Chennai | Some sample intents cannot be met literally. The agent must say so |
| There is no "Spice House 7" | A named restaurant that does not exist must not be silently swapped |
| `spice_level` runs 0 to 5, not 1 to 5 as documented | Schemas accept 0 |
| Restaurants sell several dishes with the same name at different prices | Dish id, never name, identifies a line |
| `is_open` and `open_hours` can disagree with the clock | `is_open` is the authority, as the dataset README states |

## Principles

1. A rule that matters is a function, not a sentence in a prompt.
2. One rule, one implementation. Search, menu, cart, preview and placement call the same safety function.
3. The model never holds the power to spend money. In Genie, `place_order` is not in the model's tool list.
4. Everything runs with no accounts and no keys. Postgres and an LLM are configuration, not prerequisites.
5. Report what was measured, including what failed.

## Order of work

1. Schema, seed, auth, commerce services
2. Safety rules, confirmation flow, MCP server
3. Genie runtime, rule-based planner, LLM adapter
4. Web app: chat, tool trace, live cart, tracking
5. Bonus: voice, Hinglish, group orders, time and weather suggestions, order memory, OAuth for MCP clients
6. Tests, evals, documentation
