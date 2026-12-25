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
