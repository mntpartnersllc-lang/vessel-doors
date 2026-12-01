// Vessel Doors — city water report data, read live from vesselfiltration.com so the app always matches the website.
const SITE = "https://vesselfiltration.com/";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
let cache: { at: number; cities: unknown[] } | null = null;
const TTL = 6 * 3600 * 1000;

async function load() {
  if (cache && Date.now() - cache.at < TTL) return cache.cities;
  const r = await fetch(SITE, { headers: { "User-Agent": "VesselDoors/1.0" } });
  if (!r.ok) throw new Error(`site HTTP ${r.status}`);
  const html = await r.text();
  const a = html.indexOf("var CITIES = ");
  if (a < 0) throw new Error("city data not found on site");
  const start = a + "var CITIES = ".length;
  const end = html.indexOf("];", start) + 1;
  const cities = JSON.parse(html.slice(start, end));
  if (!Array.isArray(cities) || !cities.length) throw new Error("city data empty");
  cache = { at: Date.now(), cities };
  return cities;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const cities = await load();
    return new Response(JSON.stringify({ site: SITE, cities }), {
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "private, max-age=3600" },
    });
  } catch (e) {
    if (cache) return new Response(JSON.stringify({ site: SITE, cities: cache.cities, stale: true }), { headers: { ...cors, "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ error: "Could not load water reports: " + (e as Error).message }), { status: 502, headers: { ...cors, "Content-Type": "application/json" } });
  }
});
