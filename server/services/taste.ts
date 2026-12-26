/** Memory of past orders, and suggestions from the clock and the weather. */
import { config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { canTakeOrders, CITY_CENTRES, hourInIndia } from '../domain/delivery.ts';
import { assessDish } from '../domain/safety.ts';
import type { City, Cuisine, Dish, Profile, Restaurant } from '../domain/types.ts';

interface Weather { temperature_c: number; raining: boolean }
const cache = new Map<City, { at: number; value: Weather | null }>();

/** Sends only a city centre, never the user's address. Any failure means "no weather". */
async function weatherIn(city: City): Promise<Weather | null> {
  if (!config.weatherEnabled) return null;
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.value;
  let value: Weather | null = null;
  try {
    const { lat, lng } = CITY_CENTRES[city];
    const response = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`,
      { signal: AbortSignal.timeout(1500) });
    const body = (await response.json()) as { current?: { temperature_2m: number; precipitation: number } };
    if (body.current) value = { temperature_c: Math.round(body.current.temperature_2m), raining: body.current.precipitation > 0 };
  } catch { /* suggestions still work from the clock alone */ }
  cache.set(city, { at: Date.now(), value });
  return value;
}

export function suggestCuisines(hour: number, weather: Weather | null): { meal: string; cuisines: Cuisine[]; reason: string } {
  const meal = hour >= 5 && hour < 11 ? 'breakfast' : hour >= 11 && hour < 16 ? 'lunch' : hour >= 16 && hour < 19 ? 'evening snack' : hour >= 19 && hour < 23 ? 'dinner' : 'late-night bite';
  if (weather?.raining) return { meal, cuisines: ['Street Food', 'South Indian'], reason: `It is raining, so something hot for your ${meal}` };
  if (weather && weather.temperature_c >= 34) return { meal, cuisines: ['Healthy', 'Desserts'], reason: `It is ${weather.temperature_c}°C outside, so something light for your ${meal}` };
  const byMeal: Record<string, Cuisine[]> = {
    breakfast: ['South Indian', 'Healthy'], lunch: ['Biryani', 'North Indian', 'Healthy'], 'evening snack': ['Street Food', 'Desserts'],
    dinner: ['North Indian', 'Biryani', 'Chinese', 'South Indian'], 'late-night bite': ['Desserts', 'Street Food'],
  };
  return { meal, cuisines: byMeal[meal]!, reason: `Good for ${meal === 'evening snack' ? 'an evening snack' : meal}` };
}

export function createTaste(db: Db) {
  return {
    async suggest(profile: Profile, now = new Date()) {
      const weather = await weatherIn(profile.city);
      const pick = suggestCuisines(hourInIndia(now), weather);
      const available = await db.query<{ cuisine: Cuisine }>('select distinct cuisine from restaurants where city = $1 and is_open', [profile.city]);
      const cuisines = pick.cuisines.filter((c) => available.some((a) => a.cuisine === c));
      return { ...pick, cuisines, weather };
    },

    /** The most repeated basket, checked again against today's profile and opening status. */
    async usual(profile: Profile, restaurantHint?: string) {
      const [top] = await db.query<{ restaurant_id: string; times: number }>(
        `select o.restaurant_id, count(*)::int as times from orders o join restaurants r on r.id = o.restaurant_id
         where o.user_id = $1 and o.status <> 'CANCELLED' and r.city = $2 and ($3::text is null or r.id = $3)
         group by o.restaurant_id order by times desc, max(o.placed_at) desc limit 1`,
        [profile.user_id, profile.city, restaurantHint ?? null]);
      if (!top) return { found: false as const, times_ordered: 0, restaurant: null, items: [] };
      const [restaurant] = await db.query<Restaurant>('select * from restaurants where id = $1', [top.restaurant_id]);
      const rows = await db.query<{ d: Dish; quantity: number }>(
        `select to_jsonb(d) as d, mode() within group (order by i.quantity) as quantity
         from order_items i join orders o on o.id = i.order_id join dishes d on d.id = i.dish_id
         where o.user_id = $1 and o.restaurant_id = $2 and o.status <> 'CANCELLED'
         group by d.id having count(*) * 2 >= $3 order by count(*) desc, max(o.placed_at) desc limit 4`,
        [profile.user_id, top.restaurant_id, top.times]);
      return {
        found: true as const,
        times_ordered: top.times,
        restaurant: { restaurant_id: restaurant!.id, name: restaurant!.name, is_open: canTakeOrders(restaurant!, config.enforceOpenHours) },
        items: rows.map(({ d, quantity }) => ({
          dish_id: d.id, name: d.name, quantity: Number(quantity), price: d.price, allowed_for_you: assessDish(profile, d).allowed,
        })),
      };
    },
  };
}
