import type { City, Dish, Restaurant } from './types.ts';

export const CITY_CENTRES: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

interface Point { lat: number; lng: number }

const EARTH_KM = 6371;
/** Roads are longer than straight lines. */
const ROAD_FACTOR = 1.3;
const RIDER_KMH = 30;

export function distanceKm(a: Point, b: Point): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (from: Point, to: Point): number =>
  Math.ceil(((distanceKm(from, to) * ROAD_FACTOR) / RIDER_KMH) * 60);

/** A kitchen cooks the dishes of one order in parallel, so the slowest dish decides. */
export const etaMinutes = (dishes: Pick<Dish, 'prep_minutes'>[], restaurant: Point, address: Point): number =>
  Math.max(0, ...dishes.map((d) => d.prep_minutes)) + travelMinutes(restaurant, address);

const minutesInIndia = (now: Date): number => {
  const shifted = new Date(now.getTime() + 330 * 60_000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
};

export const hourInIndia = (now: Date): number => Math.floor(minutesInIndia(now) / 60);

export function withinHours(hours: string, now: Date): boolean {
  const match = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(hours);
  if (!match) return true;
  const [open, close] = [Number(match[1]) * 60 + Number(match[2]), Number(match[3]) * 60 + Number(match[4])];
  const at = minutesInIndia(now);
  return open <= close ? at >= open && at < close : at >= open || at < close;
}

export const canTakeOrders = (r: Pick<Restaurant, 'is_open' | 'open_hours'>, enforceHours: boolean, now = new Date()): boolean =>
  r.is_open && (!enforceHours || withinHours(r.open_hours, now));
