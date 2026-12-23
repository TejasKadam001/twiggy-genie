import { config } from '../config.ts';
import type { Db, Queryable } from '../db/index.ts';
import { canTakeOrders, distanceKm, travelMinutes } from '../domain/delivery.ts';
import { assessDish, effectiveAllergens, tighten } from '../domain/safety.ts';
import type { Cuisine, Diet, Dish, Profile, Restaurant } from '../domain/types.ts';
import { safeDescription } from '../domain/untrusted.ts';
import { AppError } from '../errors.ts';

export interface SearchFilters {
  query?: string | undefined;
  cuisine?: Cuisine | undefined;
  restaurant_id?: string | undefined;
  veg_only?: boolean | undefined;
  diet?: Diet | undefined;
  exclude_allergens?: string[] | undefined;
  max_price?: number | undefined;
  min_rating?: number | undefined;
  max_eta_minutes?: number | undefined;
  min_spice?: number | undefined;
  max_spice?: number | undefined;
  include_closed?: boolean | undefined;
  sort?: 'best' | 'rating' | 'price' | 'eta' | undefined;
  limit?: number | undefined;
}

export interface DishView {
  dish_id: string;
  name: string;
  price: number;
  veg_type: Dish['veg_type'];
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  prep_minutes: number;
  eta_minutes: number;
}

export interface RestaurantView {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  about: string;
  about_quarantined: boolean;
  rating: number;
  price_band: number;
  open_hours: string;
  is_open: boolean;
  distance_km: number;
  travel_minutes: number;
}

export const dishView = (dish: Dish, travel: number): DishView => ({
  dish_id: dish.id, name: dish.name, price: dish.price, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly,
  spice_level: dish.spice_level, allergens: effectiveAllergens(dish), rating: dish.rating,
  prep_minutes: dish.prep_minutes, eta_minutes: dish.prep_minutes + travel,
});

export const restaurantView = (r: Restaurant, address: { lat: number; lng: number }): RestaurantView => {
  const about = safeDescription(r);
  return {
    restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
    about: about.text, about_quarantined: about.quarantined,
    rating: r.rating, price_band: r.price_band, open_hours: r.open_hours,
    is_open: canTakeOrders(r, config.enforceOpenHours),
    distance_km: Math.round(distanceKm(r, address) * 10) / 10,
    travel_minutes: travelMinutes(r, address),
  };
};

const singular = (word: string) => (word.length > 3 ? word.replace(/ies$/, 'y').replace(/s$/, '') : word);
const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(singular);
const STOP = new Set(['a', 'an', 'the', 'some', 'food', 'dish', 'and', 'with', 'or', 'of', 'for', 'from', 'restaurant']);

/** Every meaningful word must appear in the dish, cuisine or restaurant name. */
export function matchesQuery(query: string, dish: string, cuisine: string, restaurant: string): boolean {
  const wanted = words(query).filter((w) => !STOP.has(w));
  const have = new Set(words(`${dish} ${cuisine} ${restaurant}`));
  return wanted.every((w) => have.has(w));
}

/** Rating leads. A wait beyond half an hour costs a little. */
const bestScore = (d: DishView, r: RestaurantView) => d.rating + r.rating / 2 - Math.max(0, d.eta_minutes - 30) / 30;

const ORDER: Record<NonNullable<SearchFilters['sort']>, (a: Hit, b: Hit) => number> = {
  best: (a, b) => bestScore(b.dish, b.restaurant) - bestScore(a.dish, a.restaurant),
  rating: (a, b) => b.dish.rating - a.dish.rating,
  price: (a, b) => a.dish.price - b.dish.price,
  eta: (a, b) => a.dish.eta_minutes - b.dish.eta_minutes,
};
interface Hit { dish: DishView; restaurant: RestaurantView }

const MENU_CACHE_MS = 30_000;

export function createCatalogue(db: Db) {
  const menuCache = new Map<string, { at: number; menus: Promise<Map<string, Dish[]>> }>();

  /** Menus change rarely, so search may read a copy up to 30 s old. Opening status, carts and checkout always read the database. */
  function cityMenus(city: string): Promise<Map<string, Dish[]>> {
    const hit = menuCache.get(city);
    if (hit && Date.now() - hit.at < MENU_CACHE_MS) return hit.menus;
    const menus = db.query<Dish>('select d.* from dishes d join restaurants r on r.id = d.restaurant_id where r.city = $1 order by d.id', [city])
      .then((dishes) => Map.groupBy(dishes, (d) => d.restaurant_id));
    menuCache.set(city, { at: Date.now(), menus });
    menus.catch(() => menuCache.delete(city));
    return menus;
  }

  return {
    async search(profile: Profile, f: SearchFilters) {
      const restaurants = await db.query<Restaurant>(
        `select * from restaurants where city = $1 and ($2::text is null or cuisine = $2) and ($3::text is null or id = $3)`,
        [profile.city, f.cuisine ?? null, f.restaurant_id ?? null]);
      const menus = await cityMenus(profile.city);
      const rows = restaurants.flatMap((r) => (menus.get(r.id) ?? []).map((d) => ({ r, d })));

      const eater = tighten(profile, { diet: f.diet ?? (f.veg_only ? 'veg' : undefined), allergens: f.exclude_allergens });
      const views = new Map<string, RestaurantView>();
      const hits: Hit[] = [];
      // Why matching dishes were left out, so an agent can explain instead of guessing.
      const excluded = { allergen: 0, diet: 0, closed: 0, price: 0, too_slow: 0, rating: 0, spice: 0 };
      const blockedBy = new Set<string>();
      let matched = 0;

      for (const { r, d } of rows) {
        if (f.query && !matchesQuery(f.query, d.name, r.cuisine, r.name)) continue;
        matched += 1;
        const restaurant = views.get(r.id) ?? restaurantView(r, profile);
        views.set(r.id, restaurant);
        const dish = dishView(d, restaurant.travel_minutes);
        const verdict = assessDish(eater, d);

        if (verdict.allergens.length > 0) {
          excluded.allergen += 1;
          for (const allergen of verdict.allergens) blockedBy.add(allergen);
        } else if (verdict.dietConflict) excluded.diet += 1;
        else if (!restaurant.is_open && !f.include_closed) excluded.closed += 1;
        else if (f.max_price !== undefined && dish.price > f.max_price) excluded.price += 1;
        else if (f.max_eta_minutes !== undefined && dish.eta_minutes > f.max_eta_minutes) excluded.too_slow += 1;
        else if (f.min_rating !== undefined && Math.min(dish.rating, restaurant.rating) < f.min_rating) excluded.rating += 1;
        else if (dish.spice_level < (f.min_spice ?? 0) || dish.spice_level > (f.max_spice ?? 5)) excluded.spice += 1;
        else hits.push({ dish, restaurant });
      }

      hits.sort((a, b) => ORDER[f.sort ?? 'best'](a, b) || a.dish.dish_id.localeCompare(b.dish.dish_id));

      const grouped = new Map<string, RestaurantView & { dishes: DishView[]; matching_dishes: number }>();
      for (const { dish, restaurant } of hits) {
        const group = grouped.get(restaurant.restaurant_id) ?? { ...restaurant, dishes: [], matching_dishes: 0 };
        group.matching_dishes += 1;
        if (group.dishes.length < 3) group.dishes.push(dish);
        grouped.set(restaurant.restaurant_id, group);
      }
      return {
        city: profile.city,
        applied_diet: eater.diet,
        applied_allergens: eater.allergens,
        total_matching_dishes: hits.length,
        restaurants: [...grouped.values()].slice(0, f.limit ?? 5),
        excluded: { matched_before_filters: matched, ...excluded, blocked_allergens: [...blockedBy].sort() },
      };
    },

    async menu(profile: Profile, restaurantId: string) {
      const { restaurant, dishes } = await loadRestaurant(db, restaurantId);
      const view = restaurantView(restaurant, profile);
      return {
        restaurant: view,
        delivers_to_you: restaurant.city === profile.city,
        dishes: dishes.map((d) => {
          const verdict = assessDish(profile, d);
          return { ...dishView(d, view.travel_minutes), allowed_for_you: verdict.allowed, blocked_reasons: verdict.reasons };
        }),
      };
    },

    async restaurantNames(city: string) {
      return db.query<{ id: string; name: string }>('select id, name from restaurants where city = $1 order by id', [city]);
    },
  };
}

export async function loadRestaurant(q: Queryable, id: string) {
  const [restaurant] = await q.query<Restaurant>('select * from restaurants where id = $1', [id]);
  if (!restaurant) throw new AppError('NOT_FOUND', `No restaurant with id ${id.slice(0, 40)}.`);
  const dishes = await q.query<Dish>('select * from dishes where restaurant_id = $1 order by id', [id]);
  return { restaurant, dishes };
}
export type Catalogue = ReturnType<typeof createCatalogue>;
