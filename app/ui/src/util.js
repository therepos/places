export function km(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** A distance given in kilometres, shown in the person's units. */
export function formatKm(d, units = "km") {
  if (units === "mi") {
    const mi = d * 0.621371;
    if (mi < 0.1) return `${Math.max(10, Math.round((mi * 5280) / 10) * 10)} ft`;
    return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`;
  }
  if (d < 1) return `${Math.max(10, Math.round(d * 100) * 10)} m`;
  return d < 10 ? `${d.toFixed(1)} km` : `${Math.round(d)} km`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function clock(hour, minute) {
  const h = hour % 12 || 12;
  const suffix = hour < 12 ? "am" : "pm";
  return minute ? `${h}:${String(minute).padStart(2, "0")} ${suffix}` : `${h} ${suffix}`;
}

/** Open or closed right now at the place, from stored opening periods. Null when unknown. */
export function openState(place, now = Date.now()) {
  try {
    return computeOpenState(place, now);
  } catch {
    return null; // odd data must never take the screen down
  }
}

function computeOpenState(place, now) {
  const periods = Array.isArray(place.periods) ? place.periods : [];
  if (!periods.length || place.utc_offset == null) return null;
  if (periods.length === 1 && periods[0].open && !periods[0].close) return { open: true, label: "Open 24 hours" };
  const local = new Date(now + place.utc_offset * 60000);
  const minuteOfWeek = local.getUTCDay() * 1440 + local.getUTCHours() * 60 + local.getUTCMinutes();
  const WEEK = 7 * 1440;
  let nextOpen = null;
  for (const p of periods) {
    if (!p.open || !p.close) continue;
    const start = p.open.day * 1440 + (p.open.hour || 0) * 60 + (p.open.minute || 0);
    let end = p.close.day * 1440 + (p.close.hour || 0) * 60 + (p.close.minute || 0);
    if (end <= start) end += WEEK;
    for (const t of [minuteOfWeek, minuteOfWeek + WEEK]) {
      if (t >= start && t < end) return { open: true, label: "Open now" };
    }
    const wait = (start - minuteOfWeek + WEEK) % WEEK;
    if (nextOpen === null || wait < nextOpen.wait) nextOpen = { wait, hour: p.open.hour || 0, minute: p.open.minute || 0 };
  }
  if (nextOpen && nextOpen.wait < 12 * 60) return { open: false, label: `Opens ${clock(nextOpen.hour, nextOpen.minute)}` };
  return { open: false, label: "Closed now" };
}

export function todayHours(place, now = Date.now()) {
  if (!Array.isArray(place.hours) || !place.hours.length || place.hours.some((h) => typeof h !== "string")) return "";
  const offset = place.utc_offset ?? -new Date().getTimezoneOffset();
  const day = new Date(now + offset * 60000).getUTCDay(); // 0 = Sunday
  const line = place.hours[(day + 6) % 7] || place.hours[0]; // Google lists Monday first
  return line.replace(/^[^:]+:\s*/, "");
}

export function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const SOURCES = [
  [/instagram\./, "Instagram"], [/tiktok\./, "TikTok"], [/xiaohongshu\.|xhslink\./, "Xiaohongshu"],
  [/youtube\.|youtu\.be/, "YouTube"], [/facebook\.|fb\.watch/, "Facebook"], [/threads\./, "Threads"],
  [/(^|\.)x\.com|twitter\./, "X"], [/google\.[a-z.]+$|goo\.gl/, "Google Maps"], [/tripadvisor\./, "Tripadvisor"],
  [/reddit\./, "Reddit"], [/lemon8/, "Lemon8"], [/dianping\./, "Dianping"],
];
export function sourceName(url) {
  const h = host(url);
  if (!h) return "";
  const hit = SOURCES.find(([re]) => re.test(h));
  return hit ? hit[1] : h;
}

/** Only http(s) links may become an href. Anything else is dropped. */
export function safeUrl(url) {
  return /^https?:\/\//i.test(String(url || "").trim()) ? String(url).trim() : "";
}

export function looksLikeUrl(text) {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

export function isMapsLink(url) {
  const h = host(url);
  return h === "maps.app.goo.gl" || /^(maps\.)?google\.[a-z.]+$/.test(h) || (h === "goo.gl" && /\/maps/.test(url));
}

export function ago(isoDate) {
  if (!isoDate) return "";
  const days = Math.floor((Date.now() - new Date(isoDate + "T00:00:00").getTime()) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} wk ago`;
  return new Date(isoDate).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function shortDate(isoDate) {
  if (!isoDate) return "";
  return new Date(isoDate + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

const TINTS = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9"];
export function tint(seed) {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

export function directionsUrl(app, place) {
  const name = encodeURIComponent(place.local_name || place.name);
  const at = place.located ? `${place.lat},${place.lng}` : "";
  if (app === "amap") {
    return at
      ? `https://uri.amap.com/marker?position=${place.lng},${place.lat}&name=${name}&coordinate=gaode&callnative=1`
      : `https://uri.amap.com/search?keyword=${name}&callnative=1`;
  }
  if (app === "apple") return at ? `https://maps.apple.com/?daddr=${at}&q=${name}` : `https://maps.apple.com/?q=${name}`;
  if (at) return `https://www.google.com/maps/dir/?api=1&destination=${at}`;
  return safeUrl(place.google_maps_url) || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place.name)}`;
}

/** A phone Maps link often names a place by its full address ("400 Orchard Rd, #04-02 LaPasta, ...").
 *  When the shared post already gave the short name and the address contains it, use the short name. */
export function nameFromLink(linkName, sharedTitle) {
  const full = (linkName || "").trim();
  const short = (sharedTitle || "").split(" \u00b7 ")[0].trim();
  if (short.length >= 2 && short.length < full.length && full.toLowerCase().includes(short.toLowerCase())) return short;
  return full;
}

/** A destination's country: what the person set, else the most common country among its places. */
export function countryOf(dest, places) {
  if (dest.country) return dest.country;
  const tally = {};
  for (const p of places) if (p.destination_id === dest.id && p.country) tally[p.country] = (tally[p.country] || 0) + 1;
  return Object.keys(tally).sort((a, b) => tally[b] - tally[a] || a.localeCompare(b))[0] || "";
}

/** Destinations under country headings: biggest country first, those with no country last. */
export function groupByCountry(destinations, places) {
  const counts = {};
  for (const p of places) counts[p.destination_id] = (counts[p.destination_id] || 0) + 1;
  const groups = {};
  for (const d of destinations) {
    const country = countryOf(d, places);
    const g = (groups[country] ||= { country, total: 0, destinations: [] });
    g.destinations.push({ ...d, country, count: counts[d.id] || 0 });
    g.total += counts[d.id] || 0;
  }
  const out = Object.values(groups);
  for (const g of out) g.destinations.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return out.sort((a, b) => !a.country - !b.country || b.total - a.total || a.country.localeCompare(b.country));
}

/** Search what is already saved. Runs on the device, so it needs no Google lookup. */
export function searchSaved(text, destinations, places) {
  const q = text.trim().toLowerCase();
  if (!q) return { destinations: [], places: [] };
  const has = (...fields) => wordsIn(q, fields);
  const starts = (name) => ((name || "").toLowerCase().startsWith(q) ? 0 : 1);
  const names = Object.fromEntries(destinations.map((d) => [d.id, d.name]));
  return {
    destinations: destinations.filter((d) => has(d.name, d.country))
      .sort((a, b) => starts(a.name) - starts(b.name) || a.name.localeCompare(b.name)),
    places: places.filter((p) => has(p.name, p.local_name, p.place_type, p.note, p.address, p.district, p.city))
      .sort((a, b) => starts(a.name) - starts(b.name) || a.name.localeCompare(b.name))
      .slice(0, 40).map((p) => ({ ...p, destination_name: names[p.destination_id] || "" })),
  };
}

/** Split a name around the first match, so the match can be highlighted. */
// A trip needs four kinds of place, named for what you do there: eat, do, shop, stay. Google says what a
// place is in two ways. Its codes, such as "cafe" or "lodging", are fixed and are used when a place has them.
// Its one-line label, such as "Fast Food Restaurant", is all an older place has, so that is read as words.
export const KINDS = [["eat", "Eat"], ["do", "Do"], ["shop", "Shop"], ["stay", "Stay"], ["other", "Other"]];

const EAT_CODES = new Set(["restaurant", "cafe", "cafeteria", "coffee_shop", "bakery", "bar", "pub", "wine_bar", "bar_and_grill", "food_court",
  "meal_takeaway", "meal_delivery", "ice_cream_shop", "dessert_shop", "tea_house", "juice_shop", "bagel_shop", "donut_shop", "sandwich_shop",
  "steak_house", "diner", "deli", "brewery", "winery", "confectionery", "candy_store", "chocolate_shop", "acai_shop", "cat_cafe", "dog_cafe"]);
const STAY_CODES = new Set(["lodging", "hotel", "hostel", "motel", "inn", "resort_hotel", "extended_stay_hotel", "guest_house", "bed_and_breakfast",
  "japanese_inn", "budget_japanese_inn", "private_guest_room", "cottage", "farmstay", "campground", "camping_cabin", "rv_park", "mobile_home_park"]);
const SHOP_CODES = new Set(["store", "shopping_mall", "market", "supermarket", "department_store", "wholesaler", "drugstore"]);
const GROCER_CODES = new Set(["supermarket", "grocery_store", "asian_grocery_store", "convenience_store", "liquor_store", "food_store", "butcher_shop", "warehouse_store", "wholesaler"]);
const DO_CODES = new Set(["tourist_attraction", "museum", "art_gallery", "park", "national_park", "state_park", "dog_park", "garden", "botanical_garden",
  "zoo", "aquarium", "wildlife_park", "wildlife_refuge", "amusement_park", "amusement_center", "water_park", "historical_landmark", "historical_place",
  "cultural_landmark", "monument", "sculpture", "church", "hindu_temple", "mosque", "synagogue", "place_of_worship", "beach", "hiking_area",
  "plaza", "observation_deck", "performing_arts_theater", "movie_theater", "concert_hall", "opera_house", "philharmonic_hall", "amphitheatre",
  "auditorium", "night_club", "karaoke", "casino", "bowling_alley", "comedy_club", "video_arcade", "spa", "sauna", "massage", "public_bath",
  "stadium", "arena", "golf_course", "ski_resort", "marina", "ferris_wheel", "roller_coaster", "planetarium", "cultural_center", "visitor_center",
  "event_venue", "sports_complex", "swimming_pool", "ice_skating_rink", "adventure_sports_center", "cycling_park", "picnic_ground", "off_roading_area"]);
const codeKind = (code) => (EAT_CODES.has(code) || code.endsWith("_restaurant") ? "eat"
  : STAY_CODES.has(code) ? "stay"
  : SHOP_CODES.has(code) || GROCER_CODES.has(code) || code.endsWith("_store") || code.endsWith("_shop") ? "shop"
  : DO_CODES.has(code) || code.endsWith("_museum") || code.endsWith("_park") ? "do" : "");

const EAT_WORDS = /\b(restaurant|cafe|cafeteria|coffee|bakery|patisserie|bar|pub|izakaya|brewery|winery|bistro|diner|eatery|canteen|buffet|food|hawker|meal|dessert|ice cream|gelato|tea|juice|brunch|breakfast|steak|sushi|ramen|noodle|pizza|burger|barbecue|bbq|grill|seafood|sandwich|donut|bagel|deli|kitchen|tavern)s?\b/;
const STAY_WORDS = /\b(hotel|hostel|motel|inn|resort|lodging|lodge|guest house|guesthouse|bed and breakfast|homestay|ryokan|villa|campground|capsule)s?\b/;
const NOT_A_SHOP = /\b(barber|salon|beauty|massage|spa|workshop|repair)\b/;
const SHOP_WORDS = /\b(store|shop|shopping|mall|market|supermarket|hypermarket|boutique|outlet|bookstore|bazaar|plaza)s?\b/;
const DO_WORDS = /\b(museum|gallery|park|garden|temple|shrine|church|cathedral|mosque|landmark|attraction|monument|memorial|palace|castle|fort|tower|bridge|beach|island|lake|waterfall|mountain|trail|hiking|viewpoint|observation|zoo|aquarium|theme|amusement|theater|theatre|cinema|concert|opera|club|karaoke|casino|bowling|spa|sauna|massage|onsen|bath|stadium|arena|golf|ski|marina|street|square|district|neighborhood|old town|heritage|historical|cultural|scenic|tour)s?\b/;

/** "eat", "do", "shop", "stay", or "other" when Google's description fits none of them or there is none. */
export function kindOf(p) {
  const codes = Array.isArray(p.types) ? p.types : [];
  if (codes.length) {
    const main = codeKind(codes[0]);
    // A place to stay stays one, even with a restaurant inside. So does a shopping mall.
    if (main === "stay" || main === "eat") return main;
    // A market that also sells food to eat is saved for the food. A grocer is still a shop.
    const grocer = codes.some((c) => GROCER_CODES.has(c));
    if (!grocer && (main === "" || codes[0] === "market") && codes.some((c) => c === "food" || codeKind(c) === "eat")) return "eat";
    if (main) return main;
    return ["stay", "shop", "do"].find((kind) => codes.some((c) => codeKind(c) === kind)) || "other";
  }
  const words = (p.place_type || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!words) return "other";
  if (STAY_WORDS.test(words)) return "stay";
  if (EAT_WORDS.test(words)) return "eat";
  if (!NOT_A_SHOP.test(words) && SHOP_WORDS.test(words)) return "shop";
  return DO_WORDS.test(words) ? "do" : "other";
}

/** What to show of a saved route. Its stops in order: those still to visit, or all of them once the route is
 *  finished, by Done or because every stop has been visited. `drawn` gives where a place sits on our map. */
export function routeStops(route, places, drawn) {
  const byId = new Map(places.map((p) => [p.id, p]));
  const kept = route.ids.map((id) => byId.get(id)).filter((p) => p?.located);
  const left = kept.filter((p) => !p.visited);
  const finished = kept.length > 0 && (Boolean(route.done) || !left.length);
  let at = (route.start === "me" || route.start === "point") && route.here ? route.here : null;
  let total = 0;
  const stops = (finished ? kept : left).map((p) => {
    const here = drawn(p);
    const leg = at ? km(at, here) : null;
    at = here;
    total += leg || 0;
    return { ...p, leg, stop: true };
  });
  return { stops, total, finished };
}

/** The destinations a list of places is in, each once, in the order they first come up. */
export function destinationsOf(places, destinations) {
  return [...new Set(places.map((p) => p.destination_id))].map((id) => destinations.find((d) => d.id === id)).filter(Boolean);
}

/** A function that gives where a place sits on our map, whichever destination it is in. */
export function drawer(destinations, places) {
  const countries = new Map(destinations.map((d) => [d.id, countryOf(d, places)]));
  return (p) => onOurMap(p, p.country || countries.get(p.destination_id));
}

// Letters without their accents, in lower case, so "mong" finds "Mòng".
const fold = (text) => (text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** Whether every word typed is somewhere in these fields, in any order: "johor utc" finds "UTC Johor". Spaces do
 *  not count against a name either: "midvalley" finds "Mid Valley". */
function wordsIn(text, fields) {
  const words = fold(text).split(/\s+/).filter(Boolean);
  const all = fields.map(fold).join("\n");
  return words.every((w) => all.includes(w)) || (words.join("").length > 3 && fields.some((f) => fold(f).replace(/\s+/g, "").includes(words.join(""))));
}

/** Whether a saved place matches what was typed: its name, kind, area, address or your notes. */
export function placeMatches(p, text) {
  return wordsIn(text, [p.name, p.local_name, p.place_type, p.district, p.city, p.address, p.note]);
}

/** A name in three parts, the middle one being what was typed, or else the first word of it that is there. */
export function matchParts(name, text) {
  const low = name.toLowerCase();
  const q = [text.trim(), ...text.trim().split(/\s+/)].find((w) => w && low.includes(w.toLowerCase()));
  const at = q ? low.indexOf(q.toLowerCase()) : -1;
  return at < 0 ? [name, "", ""] : [name.slice(0, at), name.slice(at, at + q.length), name.slice(at + q.length)];
}

const recentKey = (userId) => `places:recent:${userId}`;
/** The destination this person last opened or added to, on this device. */
export function recentDestination(userId) {
  try {
    return Number(localStorage.getItem(recentKey(userId))) || null;
  } catch {
    return null;
  }
}
export function noteRecentDestination(userId, destId) {
  try {
    if (userId && destId) localStorage.setItem(recentKey(userId), String(destId));
  } catch { /* storage is unavailable: the row simply does not show */ }
}

const MAINLAND_CHINA = ["china", "mainland china", "people's republic of china", "prc", "中国", "中国大陆"];
/** Google Maps is blocked or badly out of date in mainland China. Hong Kong, Macao and Taiwan are separate and fine. */
export function inMainlandChina(country) {
  return MAINLAND_CHINA.includes((country || "").trim().toLowerCase());
}

/** Which map app Directions opens: the choice made for this destination, else the person's usual app,
 *  else Amap in mainland China and Google Maps everywhere else. */
export function mapsAppFor({ destChoice, usual, country }) {
  return destChoice || usual || (inMainlandChina(country) ? "amap" : "google");
}

/** Where the how-to notes live, so the screens can stay short. */
export const GUIDE_URL = "https://github.com/therepos/places";

// ── positions in mainland China ─────────────────────────────
// Maps made in China (Google's included) use a shifted grid, GCJ-02, about 500 m off the worldwide
// one, WGS-84, that OpenStreetMap and a phone's GPS use. Stored positions stay as Google gave them,
// which is what Amap and Google Maps expect in a link. Only our own map and distances convert.
const GCJ_A = 6378245.0;
const GCJ_EE = 0.00669342162296594323;
function gcjShift(lat, lng) {
  const x = lng - 105, y = lat - 35, pi = Math.PI;
  let dLat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  dLat += ((20 * Math.sin(6 * x * pi) + 20 * Math.sin(2 * x * pi)) * 2) / 3;
  dLat += ((20 * Math.sin(y * pi) + 40 * Math.sin((y / 3) * pi)) * 2) / 3;
  dLat += ((160 * Math.sin((y / 12) * pi) + 320 * Math.sin((y * pi) / 30)) * 2) / 3;
  let dLng = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  dLng += ((20 * Math.sin(6 * x * pi) + 20 * Math.sin(2 * x * pi)) * 2) / 3;
  dLng += ((20 * Math.sin(x * pi) + 40 * Math.sin((x / 3) * pi)) * 2) / 3;
  dLng += ((150 * Math.sin((x / 12) * pi) + 300 * Math.sin((x / 30) * pi)) * 2) / 3;
  const rad = (lat / 180) * pi;
  const magic = 1 - GCJ_EE * Math.sin(rad) ** 2;
  return {
    lat: (dLat * 180) / (((GCJ_A * (1 - GCJ_EE)) / (magic * Math.sqrt(magic))) * pi),
    lng: (dLng * 180) / ((GCJ_A / Math.sqrt(magic)) * Math.cos(rad) * pi),
  };
}
export function wgsToGcj(lat, lng) {
  const d = gcjShift(lat, lng);
  return { lat: lat + d.lat, lng: lng + d.lng };
}
export function gcjToWgs(lat, lng) {
  let at = { lat, lng };
  for (let i = 0; i < 3; i++) { // the shift barely changes over 500 m, so this settles to under a metre
    const there = wgsToGcj(at.lat, at.lng);
    at = { lat: at.lat - (there.lat - lat), lng: at.lng - (there.lng - lng) };
  }
  return at;
}
/** Where to draw a place on our own map, and measure from. */
export function onOurMap(point, country) {
  if (point?.lat == null || !inMainlandChina(country)) return point;
  return { ...point, ...gcjToWgs(point.lat, point.lng) };
}

// ── a suggested order for a day ─────────────────────────────
/** Length in km of visiting `points` in the given order, starting at `start` when there is one. */
function pathLength(start, points) {
  let total = 0, at = start;
  for (const p of points) {
    if (at) total += km(at, p);
    at = p;
  }
  return total;
}

/** The shortest order in which to visit `points` ({id, lat, lng}), leaving from `start` ({lat, lng}).
 *  Exact for up to eight stops. Beyond that: nearest next stop, then untangle crossings. Straight-line
 *  distance throughout, which is enough to put a day's stops in a sensible sequence. */
export function suggestOrder(points, start) {
  if (points.length < 2) return points.map((p) => p.id);
  let best = null, bestLength = Infinity;
  if (points.length <= 8) {
    const used = new Array(points.length).fill(false), path = [];
    const walk = (length, at) => {
      if (length >= bestLength) return;
      if (path.length === points.length) { best = path.slice(); bestLength = length; return; }
      for (let i = 0; i < points.length; i++) {
        if (used[i]) continue;
        used[i] = true; path.push(points[i]);
        walk(length + (at ? km(at, points[i]) : 0), points[i]);
        path.pop(); used[i] = false;
      }
    };
    walk(0, start);
    return best.map((p) => p.id);
  }
  const left = points.slice(), path = [];
  let at = start || left[0];
  while (left.length) {
    let nearest = 0;
    for (let i = 1; i < left.length; i++) if (km(at, left[i]) < km(at, left[nearest])) nearest = i;
    at = left.splice(nearest, 1)[0];
    path.push(at);
  }
  for (let improved = true; improved;) {
    improved = false;
    for (let i = 0; i < path.length - 1; i++) {
      for (let j = i + 1; j < path.length; j++) {
        const flipped = [...path.slice(0, i), ...path.slice(i, j + 1).reverse(), ...path.slice(j + 1)];
        if (pathLength(start, flipped) + 1e-9 < pathLength(start, path)) { path.splice(0, path.length, ...flipped); improved = true; }
      }
    }
  }
  return path.map((p) => p.id);
}

/** One Google Maps link for a whole route. With no `origin`, Google starts from where the person is.
 *  Google takes a destination and up to nine stops before it, so longer routes open their first ten. */
export function routeUrl(stops, origin) {
  const at = (p) => `${p.lat},${p.lng}`;
  const leg = stops.slice(0, 10);
  const params = new URLSearchParams({ api: "1", destination: at(leg[leg.length - 1]) });
  if (origin) params.set("origin", at(origin));
  if (leg.length > 1) params.set("waypoints", leg.slice(0, -1).map(at).join("|"));
  return `https://www.google.com/maps/dir/?${params}`;
}
