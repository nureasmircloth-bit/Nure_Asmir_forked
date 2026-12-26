// Address search (Geoapify). The key stays on the server: browsers ask our own /api/geo/* routes, which also cache answers.

export type GeoSuggestion = { id: string; label: string; address: string; city: string; province?: string | null; lat: number; lon: number };

type GeoFeature = { properties?: Record<string, unknown> };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Geoapify autocomplete answer → the few fields the shop needs. Anything unexpected is skipped, never thrown. */
export function parseSuggestions(json: unknown): GeoSuggestion[] {
  const features = (json as { features?: GeoFeature[] } | null)?.features;
  if (!Array.isArray(features)) return [];
  const out: GeoSuggestion[] = [];
  for (const feature of features) {
    const p = (feature as GeoFeature | null)?.properties ?? {};
    const lat = Number(p.lat);
    const lon = Number(p.lon);
    const label = text(p.formatted);
    if (!label || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const street = [text(p.housenumber), text(p.street)].filter(Boolean).join(" ");
    const place = [text(p.name) && text(p.name) !== street ? text(p.name) : "", street, text(p.suburb) || text(p.district)].filter(Boolean).join(", ");
    out.push({
      id: text(p.place_id) || `${lat},${lon}`,
      label,
      address: place || label,
      city: text(p.city) || text(p.town) || text(p.county) || text(p.state_district),
      province: provinceFromState(text(p.state), text(p.city)),
      lat,
      lon,
    });
  }
  return out;
}

/** Cleans what the shopper typed before it is sent anywhere: collapse spaces, cap the length. */
export function cleanQuery(value: string | null | undefined): string {
  return String(value ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

export const MIN_QUERY = 3;
/** How long the shopper must stop typing before a request is sent. */
export const TYPING_PAUSE_MS = 450;

export function mapsLink(lat: number, lon: number): string {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
}

/* ---- GPS / map pin → address ---- */

export const PROVINCES = ["Punjab", "Sindh", "Khyber Pakhtunkhwa", "Balochistan", "Islamabad Capital Territory", "Gilgit-Baltistan", "Azad Jammu and Kashmir"] as const;

/** Geoapify's "state" text → the province names the checkout uses (null when it is not clearly one of them). */
export function provinceFromState(state: string | null | undefined, city?: string | null): string | null {
  const text = `${state ?? ""} ${city ?? ""}`.toLowerCase();
  if (!text.trim()) return null;
  if (/islamabad/.test(text)) return "Islamabad Capital Territory";
  if (/khyber|pakhtun|k\.?p\.?k|nwfp/.test(text)) return "Khyber Pakhtunkhwa";
  if (/gilgit|baltistan/.test(text)) return "Gilgit-Baltistan";
  if (/azad|kashmir|ajk/.test(text)) return "Azad Jammu and Kashmir";
  if (/balochistan|baluchistan/.test(text)) return "Balochistan";
  if (/sindh|sind\b/.test(text)) return "Sindh";
  if (/punjab/.test(text)) return "Punjab";
  return null;
}

/** Roughly the box around Pakistan – a pin outside it is almost certainly a mistake (or a stray GPS reading). */
export function insidePakistan(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= 23.4 && lat <= 37.2 && lon >= 60.8 && lon <= 77.9;
}

export type ReverseResult = { label: string; address: string; city: string; province: string | null; lat: number; lon: number };

/** Geoapify reverse-geocoding answer → what the checkout form needs. */
export function parseReverse(json: unknown, lat: number, lon: number): ReverseResult | null {
  const p = ((json as { features?: Array<{ properties?: Record<string, unknown> }> } | null)?.features?.[0]?.properties ?? null) as Record<string, unknown> | null;
  if (!p) return null;
  const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const label = str(p.formatted);
  if (!label) return null;
  const street = [str(p.housenumber), str(p.street)].filter(Boolean).join(" ");
  const name = str(p.name) && str(p.name) !== street ? str(p.name) : "";
  const address = [name, street, str(p.suburb) || str(p.district)].filter(Boolean).join(", ") || label;
  const city = str(p.city) || str(p.town) || str(p.village) || str(p.county) || str(p.state_district);
  return { label, address, city, province: provinceFromState(str(p.state), city), lat, lon };
}

/** One map tile is identified by zoom/x/y; reject anything that is not a real tile address (keeps the proxy from being used as an open relay). */
export function validTile(z: number, x: number, y: number): boolean {
  if (![z, x, y].every(Number.isInteger) || z < 5 || z > 18) return false;
  const max = 2 ** z;
  return x >= 0 && y >= 0 && x < max && y < max;
}

export type ZoneLike = { id: string; cities?: string[]; provinces?: string[] };

const CAPITAL = "Islamabad Capital Territory";
/** Short names people really type for a city. */
const CITY_SHORT: Record<string, string> = { khi: "karachi", lhr: "lahore", isb: "islamabad", isl: "islamabad", islamabd: "islamabad", islambad: "islamabad", pindi: "rawalpindi", rwp: "rawalpindi", krachi: "karachi", karachy: "karachi" };
/** "G-11, Islamabad." → " g 11 islamabad " (words with a space on both sides, so whole words can be looked up). */
const cityWords = (value: string | null | undefined) => {
  const words = (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  return words.length ? ` ${words.map((word) => CITY_SHORT[word] ?? word).join(" ")} ` : "";
};

/**
 * Which delivery area does a place belong to?
 *  1. an area that names the city (Lahore → "Lahore & Islamabad"), also when more is typed around it ("DHA Lahore", "Lahore Cantt."), unless the
 *     province says it is somewhere else ("Lahore Colony" in Sindh)
 *  2. Islamabad Capital Territory is one city: the area that names Islamabad, whatever sector was typed as the city
 *  3. otherwise a catch-all area – one with no cities listed – that covers the province ("KPK" and "Khyber Pakhtunkhwa" count as the same)
 * A place that fits none gets null, and the shopper chooses.
 */
export function matchZone<T extends ZoneLike>(zones: T[], city: string | null | undefined, province: string | null | undefined): T | null {
  const typed = cityWords(city);
  const wantedProvince = provinceFromState(province);
  const namesCapital = (zone: T) => (zone.cities ?? []).some((name) => cityWords(name).includes(" islamabad "));
  if (typed) {
    const byCity = zones.find((zone) => (zone.cities ?? []).some((name) => cityWords(name) === typed));
    if (byCity) return byCity;
    const covers = (zone: T) => {
      if (wantedProvince === CAPITAL) return namesCapital(zone);
      return !wantedProvince || !(zone.provinces ?? []).length || (zone.provinces ?? []).some((name) => provinceFromState(name) === wantedProvince);
    };
    const within = zones.find((zone) => covers(zone) && (zone.cities ?? []).some((name) => cityWords(name) && typed.includes(cityWords(name))));
    if (within) return within;
  }
  if (!wantedProvince) return null;
  if (wantedProvince === CAPITAL) {
    const capital = zones.find(namesCapital);
    if (capital) return capital;
  }
  return zones.find((zone) => (zone.cities ?? []).length === 0 && (zone.provinces ?? []).some((name) => provinceFromState(name) === wantedProvince)) ?? null;
}
