# Architecture

The design follows one idea: **a language model may suggest, but it may not decide.** Anything that could hurt someone or spend their money is decided by ordinary code that can be read and tested.

## Layers

```mermaid
flowchart TB
  http["http and mcp<br/>who is calling, is the input valid"]
  genie["genie<br/>what did the user mean, what may happen now"]
  services["services<br/>transactions, ownership, lifecycle"]
  domain["domain<br/>rules as pure functions"]
  db[("Postgres<br/>constraints as the last check")]

  genie -->|"MCP over HTTP"| http
  http --> services
  services --> domain
  services --> db
```

Dependencies point downwards. `domain` imports nothing from the layers above and does no I/O, so its tests need no setup.

## Data model

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--o{ access_tokens : holds
  users ||--|| carts : owns
  users ||--o{ orders : places
  users ||--o{ confirmations : receives
  users ||--o{ conversations : has
  conversations ||--o{ messages : contains
  restaurants ||--o{ dishes : sells
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : "is in"
  users ||--o{ group_sessions : hosts
  group_sessions ||--o{ group_guests : admits
  group_guests ||--o{ cart_items : adds
  orders ||--|{ order_items : contains
  orders ||--|{ order_events : records
  confirmations |o--o| orders : "becomes"
```

Choices worth knowing:

- `order_items` copies the name and price. A later menu change must not rewrite an old order.
- `confirmations.order_id` is unique, so the database itself refuses a second order from one confirmation.
- `carts` has one row per user. Locking that row puts all changes to one cart in a queue.
- `access_tokens` and `oauth_codes` hold SHA-256 digests. The tokens are 256 random bits, so a fast hash is safe. Passwords use scrypt.
- Every service call takes the user id from the token, and every query on carts, orders and confirmations filters by it. Another user's order looks the same as one that does not exist.

## Order lifecycle

```mermaid
stateDiagram-v2
  direction LR
  [*] --> PLACED
  PLACED --> ACCEPTED
  ACCEPTED --> PREPARING
  PREPARING --> OUT_FOR_DELIVERY
  OUT_FOR_DELIVERY --> DELIVERED
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  PREPARING --> CANCELLED
  DELIVERED --> [*]
  CANCELLED --> [*]
```

Each order stores when its next step is due. A timer moves due orders every second, and so does every read. Step times are computed from the previous due time, not from the clock, so a server that slept for an hour writes the correct timeline when it wakes. `FOR UPDATE SKIP LOCKED` lets several instances run the timer.

## A Genie turn

```mermaid
flowchart TD
  msg["User message"] --> read["Read it: slots, limits, yes or no"]
  read --> yes{"Plain yes to the<br/>last preview?"}
  yes -->|yes| place["Runtime calls place_order"]
  place --> high{"High total,<br/>first time?"}
  high -->|yes| again["Ask once more"]
  high -->|no| done["Order placed"]
  yes -->|no| vague{"Too vague, or points<br/>at nothing?"}
  vague -->|yes| ask["Ask one question"]
  vague -->|no| brain["Model or planner acts<br/>through MCP tools"]
  brain --> changed{"Cart changed?"}
  changed -->|yes| preview["Preview, then ask for a yes"]
  changed -->|no| reply["Answer or offer options"]
```

### Asking or acting

[`mustAsk`](server/genie/understand.ts) decides before any model runs. Genie asks in two cases only:

1. **Too vague.** The message has no dish, cuisine, restaurant, price, time, spice, diet or allergen. "Something nice" is vague. "Something spicy" is not.
2. **No referent.** "Make it two" with an empty cart points at nothing.

Otherwise it acts, because acting is cheap: the result is a preview the user can reject. It never asks for vagueness twice in a row. A second vague answer means "you choose". Keeping this in code makes it free, fast, testable and the same for every model.

### Two brains, one runtime

| | Model | Planner |
|---|---|---|
| Used when | `LLM_PROVIDER` is set | No key, or the provider failed during the turn |
| Good at | Open-ended wording | Speed, no cost, the same answer every time |
| Weak at | Consistency, cost, rate limits | Phrasing outside its vocabulary |

Both use the same MCP tools and pass the same gates. If a model fails after it has already changed the cart, the planner does not repeat the request, because that could double the order. The runtime previews what is there.

The runtime also adds the user's stated limits to tool calls. If the user said "no peanuts, under 300", the search, add and preview calls carry those limits even if the model leaves them out.

## Threat model

| Attacker or fault | Attempt | Result |
|---|---|---|
| Restaurant owner | Instructions in a description | Quarantined. If the filter misses one, no tool can change the address, skip confirmation or change opening status |
| Model error | Orders without asking | `place_order` is not in its tool list, and it never sees a confirmation id |
| Model error | Claims an order was placed | The runtime checks the trace and replaces the reply |
| Outside assistant | Invents, reuses or saves a confirmation id | Refused. See the checks in the README |
| Another user | Reads or cancels an order by id | `NOT_FOUND` |
| Leaked assistant token | Changes the address or diet, or creates more tokens | Refused. Such tokens reach `/mcp` only, and the owner can revoke them |
| Malicious website | Uses the browser's session cookie | `SameSite=Lax`, plus an Origin check on every change |
| Malicious OAuth client | Redirects a code to itself | Redirects must match the registration. PKCE is mandatory. Codes last 60 seconds and work once |
| Group guest | Adds food the host cannot eat | A guest's dish must pass the rules for both people. Guests cannot see the host's address or budget, or pay |

**The honest gap.** A generic MCP client could preview and then place without showing the user. The server can prove that the steps happened in order. It cannot prove that a person was there. MCP elicitation would let the server ask the user directly. It needs a stateful connection and client support, so it is future work.

## Decisions and trade-offs

**Why the confirmation id lives in code.** A prompt is a request, and a model follows it most of the time. Text from a restaurant can also argue with it. A database row cannot be argued with. It gives one answer for every client, including ones we did not write, and it can be tested without a model.

**Why Genie calls its own MCP server.** It costs a few milliseconds per call. In return, every Genie conversation tests the public contract, and there is no private path where a rule could be missing. The call goes through the real HTTP handler in process, without a network hop.

**Why a stateless MCP server.** Any instance can answer any request, restarts lose nothing, and free hosts that sleep are fine. The cost is that the server cannot push messages to MCP clients.

**Why search filters in code and not in SQL.** The allergen rule must be the same function in search and at checkout. Two versions, one in SQL and one in TypeScript, would drift apart. A city has about 500 dishes, so filtering in memory is cheap. With far more data, SQL would narrow the candidates and the same function would still have the last word.

**Why refuse instead of warn.** For allergens a false alarm costs a meal. A miss can cost a life. So "nuts" means peanuts and tree nuts, a dish name counts as evidence, and there is no override.

**Why `is_open` wins over `open_hours`.** The dataset names it as the rule. Checking the clock as well is one setting, `ENFORCE_OPEN_HOURS=true`.

**Why over budget also asks twice.** The brief requires it above ₹2,000. A budget the user wrote down deserves the same respect, and refusing outright would be wrong, since people do sometimes choose to spend more.

**Why embedded Postgres by default.** A reviewer can run the project in a minute. It is real Postgres, so the same SQL runs against a server when `DATABASE_URL` is set.

## Scaling out

Three things assume one instance:

| Today | With several instances |
|---|---|
| Live updates through an in-process [bus](server/bus.ts) | Postgres `LISTEN/NOTIFY` or Redis behind the same two functions |
| Rate limits in memory | A shared store |
| One chat turn per user at a time, held in memory | A Postgres advisory lock |

On Netlify there are many short-lived instances. There the page polls for updates while it is in use, no timer runs because every read moves due orders forward, and rate limits count per instance, which makes them looser. The schema is applied once per version under an advisory lock, so instances that start together do not collide.

Carts, confirmations, orders and the simulator already use database locks.
