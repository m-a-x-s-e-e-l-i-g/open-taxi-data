import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const MAX_SOURCE_BYTES = 2_000_000;
const MAX_RESPONSE_BYTES = 4_000_000;
const HEADERS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };

function validBounds(bounds) {
  const [west, south, east, north] = bounds;
  return bounds.length === 4 && bounds.every(Number.isFinite)
    && -180 <= west && west < east && east <= 180 && -90 <= south && south < north && north <= 90;
}

function inside([lon, lat], [west, south, east, north]) {
  return lon >= west && lon <= east && lat >= south && lat <= north;
}

function intersects([west, south, east, north], [left, bottom, right, top]) {
  return west <= right && east >= left && south <= top && north >= bottom;
}

export async function readRegistry(directory = resolve("feeds")) {
  const names = (await readdir(directory)).filter(name => name.endsWith(".json")).sort();
  const regions = await Promise.all(names.map(async name => JSON.parse(await readFile(resolve(directory, name), "utf8"))));
  const sources = regions.flatMap(({ region, sources }) => sources.map(source => ({ ...source, region })));
  const ids = new Set();
  for (const source of sources) {
    const { id, name, region, bounds, url, documentation, attribution, license_url, interval_seconds, max_age_seconds } = source;
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id) || ids.has(id) || !/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(region)
      || typeof name !== "string" || !name || typeof attribution !== "string" || !attribution
      || !Array.isArray(bounds) || !validBounds(bounds)
      || ![url, documentation, license_url].every(value => new URL(value).protocol === "https:")
      || !Number.isInteger(interval_seconds) || interval_seconds < 30 || interval_seconds > 3600
      || !Number.isInteger(max_age_seconds) || max_age_seconds < interval_seconds || max_age_seconds > 3600) {
      throw new Error(`Invalid feed registry entry: ${id}`);
    }
    ids.add(id);
  }
  return sources;
}

function normalize(document, source, now) {
  if (document?.type !== "FeatureCollection" || !Array.isArray(document.features)) throw new Error("Invalid GeoJSON feed");
  // The snapshot timestamp can be at collection level or on the upstream MultiPoint feature.
  const stamp = document.observed_at ?? document.features[0]?.properties?.timestamp;
  const updated = typeof stamp === "number" ? stamp : typeof stamp === "string" ? Date.parse(stamp) / 1000 : NaN;
  if (!Number.isFinite(updated) || updated > now + 30 || updated + source.max_age_seconds <= now) {
    throw new Error("Missing or expired taxi snapshot timestamp");
  }
  const points = new Map();
  for (const feature of document.features) {
    const geometry = feature?.geometry;
    const coordinates = geometry?.type === "Point" ? [geometry.coordinates] : geometry?.type === "MultiPoint" ? geometry.coordinates : [];
    if (!Array.isArray(coordinates)) continue;
    for (const pair of coordinates) {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite) || !inside(pair, source.bounds)) continue;
      // Coordinate IDs describe a map point. Upstream vehicle and driver IDs are discarded.
      const id = `${source.id}:${pair.join(",")}`;
      if (!points.has(id)) points.set(id, { type: "Feature", id, geometry: { type: "Point", coordinates: pair }, properties: { source: source.id } });
    }
  }
  return { updated, expires: updated + source.max_age_seconds, points: [...points.values()] };
}

async function readJson(response) {
  if (!response.ok || !response.body) throw new Error(`Upstream responded ${response.status}`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > MAX_SOURCE_BYTES) throw new Error("Taxi feed too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createApi(sources, { fetchImpl = fetch, clock = () => Date.now() / 1000 } = {}) {
  const snapshots = new Map();
  const inFlight = new Map();
  async function snapshot(source) {
    const previous = snapshots.get(source.id);
    if (previous?.retryAt > clock()) return previous;
    if (inFlight.has(source.id)) return inFlight.get(source.id);
    const refresh = (async () => {
      let next;
      try {
        const upstream = await fetchImpl(source.url, { redirect: "error", signal: AbortSignal.timeout(8000), headers: { Accept: "application/json", "User-Agent": "OpenTaxiData/0.1" } });
        if ([429, 503].includes(upstream.status)) {
          const value = upstream.headers.get("Retry-After");
          const retryAt = /^\d+$/.test(value ?? "") ? clock() + Number(value) : Date.parse(value ?? "") / 1000;
          next = { ...previous, error: true, retryAt: Math.max(clock() + source.interval_seconds, retryAt || 0) };
          await upstream.body?.cancel();
        } else {
          next = { ...normalize(await readJson(upstream), source, clock()), retryAt: clock() + source.interval_seconds };
        }
      } catch {
        next = { ...previous, error: true, retryAt: clock() + source.interval_seconds };
      }
      snapshots.set(source.id, next);
      return next;
    })();
    inFlight.set(source.id, refresh);
    try { return await refresh; } finally { inFlight.delete(source.id); }
  }

  return async request => {
    const url = new URL(request.url);
    if (request.method !== "GET") return Response.json({ error: "Use GET" }, { status: 405, headers: { ...HEADERS, Allow: "GET" } });
    if (url.pathname !== "/v1/taxis") return Response.json({ error: "Unknown endpoint" }, { status: 404, headers: HEADERS });
    const bbox = url.searchParams.get("bbox");
    const parts = bbox?.split(",");
    const bounds = parts?.map(Number);
    if (parts && (parts.some(value => !value.trim()) || !validBounds(bounds))) {
      return Response.json({ error: "Use bbox=west,south,east,north" }, { status: 400, headers: HEADERS });
    }
    const selected = sources.filter(source => !bounds || intersects(source.bounds, bounds));
    const current = await Promise.all(selected.map(snapshot));
    const now = clock();
    const features = [];
    const coverage = selected.map(({ url: _url, interval_seconds: _interval, max_age_seconds: _age, ...source }, index) => {
      const data = current[index];
      const recent = data.expires > now;
      if (recent) for (const feature of data.points) {
        if (!bounds || inside(feature.geometry.coordinates, bounds)) features.push(feature);
      }
      return { ...source, status: recent ? data.error ? "stale" : "fresh" : "unavailable",
        observed_at: data.updated ?? null, expires_at: data.expires ?? null };
    });
    const body = JSON.stringify({ type: "FeatureCollection", features, sources: coverage });
    if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) {
      return Response.json({ error: "Request a smaller bbox" }, { status: 413, headers: HEADERS });
    }
    const nextRefresh = Math.min(now + 60, ...current.map(data => data.retryAt));
    const expires = Math.min(...coverage.filter(source => source.expires_at > now).map(source => source.expires_at));
    const ttl = Math.max(0, Math.floor(Math.min(expires, nextRefresh) - now));
    return new Response(body, { headers: { ...HEADERS, "Content-Type": "application/geo+json; charset=utf-8",
      "Netlify-Vary": "query=bbox", "Netlify-CDN-Cache-Control": `public, s-maxage=${ttl}, durable` } });
  };
}
