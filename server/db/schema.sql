-- Twiggy schema. Idempotent: applied on every start.

create table if not exists users (
  id            text primary key,
  kind          text not null check (kind in ('member', 'eval')),
  email         text unique,
  password_hash text,
  created_at    timestamptz not null default now(),
  check (kind = 'eval' or (email is not null and password_hash is not null))
);

create table if not exists profiles (
  user_id      text primary key references users(id) on delete cascade,
  name         text not null,
  diet         text not null check (diet in ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens    text[] not null default '{}',
  budget       integer check (budget > 0),
  city         text not null,
  address_line text not null,
  lat          double precision not null,
  lng          double precision not null
);

-- Only SHA-256 digests are stored. A leaked table contains no usable credential.
create table if not exists access_tokens (
  id           text primary key,
  user_id      text not null references users(id) on delete cascade,
  kind         text not null check (kind in ('session', 'mcp', 'oauth', 'eval')),
  digest       text not null unique,
  label        text not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  last_used_at timestamptz,
  revoked_at   timestamptz
);
create index if not exists access_tokens_user on access_tokens(user_id);

create table if not exists oauth_clients (
  id            text primary key,
  name          text not null,
  redirect_uris text[] not null,
  created_at    timestamptz not null default now()
);

create table if not exists oauth_codes (
  digest         text primary key,
  client_id      text not null references oauth_clients(id) on delete cascade,
  user_id        text not null references users(id) on delete cascade,
  redirect_uri   text not null,
  code_challenge text not null,
  expires_at     timestamptz not null,
  used_at        timestamptz
);

create table if not exists restaurants (
  id          text primary key,
  name        text not null,
  city        text not null,
  cuisine     text not null,
  description text not null,
  lat         double precision not null,
  lng         double precision not null,
  rating      double precision not null,
  open_hours  text not null,
  is_open     boolean not null,
  price_band  integer not null
);
create index if not exists restaurants_city on restaurants(city);

create table if not exists dishes (
  id            text primary key,
  restaurant_id text not null references restaurants(id),
  name          text not null,
  veg_type      text not null check (veg_type in ('veg', 'egg', 'nonveg')),
  jain_friendly boolean not null,
  spice_level   integer not null check (spice_level between 0 and 5),
  allergens     text[] not null,
  price         integer not null check (price > 0),
  prep_minutes  integer not null check (prep_minutes >= 0),
  rating        double precision not null
);
create index if not exists dishes_restaurant on dishes(restaurant_id);

-- One live cart per user, one restaurant per cart.
create table if not exists carts (
  user_id       text primary key references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  updated_at    timestamptz not null default now()
);

create table if not exists group_sessions (
  code       text primary key,
  user_id    text not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  closed_at  timestamptz
);

create table if not exists group_guests (
  id        text primary key,
  code      text not null references group_sessions(code) on delete cascade,
  digest    text not null unique,
  name      text not null,
  diet      text not null check (diet in ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens text[] not null default '{}'
);

create table if not exists cart_items (
  id       bigint generated always as identity primary key,
  user_id  text not null references carts(user_id) on delete cascade,
  dish_id  text not null references dishes(id),
  guest_id text references group_guests(id) on delete cascade,
  quantity integer not null check (quantity between 1 and 50)
);
create unique index if not exists cart_items_line on cart_items(user_id, dish_id, coalesce(guest_id, ''));

create table if not exists orders (
  id             text primary key,
  user_id        text not null references users(id) on delete cascade,
  restaurant_id  text not null references restaurants(id),
  status         text not null check (status in ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  total          integer not null check (total > 0),
  prep_minutes   integer not null,
  travel_minutes integer not null,
  address_line   text not null,
  city           text not null,
  placed_at      timestamptz not null default now(),
  next_status_at timestamptz
);
create index if not exists orders_user on orders(user_id, placed_at desc);
create index if not exists orders_due on orders(next_status_at) where next_status_at is not null;

create table if not exists order_items (
  order_id   text not null references orders(id) on delete cascade,
  line       integer not null,
  dish_id    text not null references dishes(id),
  name       text not null,
  unit_price integer not null,
  quantity   integer not null check (quantity > 0),
  added_by   text,
  primary key (order_id, line)
);

create table if not exists order_events (
  order_id text not null references orders(id) on delete cascade,
  status   text not null,
  at       timestamptz not null default now(),
  primary key (order_id, status)
);

-- The spending gate. order_id is unique, so one confirmation can never produce two orders.
create table if not exists confirmations (
  id         text primary key,
  user_id    text not null references users(id) on delete cascade,
  cart_hash  text not null,
  total      integer not null,
  stage      integer not null default 1 check (stage in (1, 2)),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz,
  order_id   text unique references orders(id) on delete cascade
);
create index if not exists confirmations_user on confirmations(user_id);

create table if not exists conversations (
  id         text primary key,
  user_id    text not null references users(id) on delete cascade,
  state      jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists conversations_user on conversations(user_id, created_at desc);

create table if not exists messages (
  id              bigint generated always as identity primary key,
  conversation_id text not null references conversations(id) on delete cascade,
  role            text not null check (role in ('user', 'assistant')),
  content         text not null,
  trace           jsonb not null default '[]',
  created_at      timestamptz not null default now()
);
create index if not exists messages_conversation on messages(conversation_id, id);
