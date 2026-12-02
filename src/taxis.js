import { createHmac, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { addPoint, availabilityStates, hongKongReports, inside, isCurrent, parseStamp, withCurrentAvailability } from "../public/assets/observations.mjs";

const MAX_SOURCE_BYTES = 2_000_000;
const MAX_RESPONSE_BYTES = 4_000_000;
const HEADERS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "Netlify-Vary": "query=bbox|availability" };

function validBounds(bounds) {
  const [west, south, east, north] = bounds;
  return bounds.length === 4 && bounds.every(Number.isFinite)
    && -180 <= west && west < east && east <= 180 && -90 <= south && south < north && north <= 90;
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
    const { id, name, region, bounds, url, documentation, attribution, license_url, interval_seconds, max_age_seconds,
      format = "geojson", default_availability = "unknown" } = source;
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id) || ids.has(id) || !/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(region)
      || typeof name !== "string" || !name || typeof attribution !== "string" || !attribution
      || !Array.isArray(bounds) || !validBounds(bounds)
      || ![url, documentation, license_url].every(value => new URL(value).protocol === "https:")
      || !["geojson", "hk-taxi-fleet", "merano-taxi"].includes(format)
      || !availabilityStates.includes(default_availability)
      || !Number.isInteger(interval_seconds) || interval_seconds < 30 || interval_seconds > 3600
      || !Number.isInteger(max_age_seconds) || max_age_seconds < interval_seconds || max_age_seconds > 3600) {
      throw new Error(`Invalid feed registry entry: ${id}`);
    }
    ids.add(id);
  }
  return sources;
}

function* meranoReports(document, now, maxAge) {
  if (!Array.isArray(document?.data)) throw new Error("Invalid Merano taxi feed");
  const vehicles = new Map();
  for (const row of document.data) {
    if (row?.sorigin !== "smart-taxi-merano" || row.sactive !== true || typeof row.scode !== "string"
      || !["state", "position"].includes(row.tname)) continue;
    // The publisher's measurement clock can be ahead of its ingestion clock.
    const stamp = Math.min(parseStamp(row.mvalidtime), parseStamp(row.mtransactiontime));
    if (!Number.isFinite(stamp)) continue;
    const vehicle = vehicles.get(row.scode) ?? {};
    if (!vehicle[row.tname] || stamp > vehicle[row.tname].stamp) vehicle[row.tname] = { stamp, value: row.mvalue };
    vehicles.set(row.scode, vehicle);
  }
  const coordinate = value => typeof value === "string" && value.trim() ? Number(value.replace(",", ".")) : value;
  for (const [vehicleId, { state, position }] of vehicles) {
    const stateStamp = isCurrent(state?.stamp, now, maxAge) ? state.stamp : -Infinity;
    const pointStamp = isCurrent(position?.stamp, now, maxAge) ? position.stamp : -Infinity;
    let availability = "unknown";
    if (stateStamp > -Infinity) {
      if (["FREE", "AVAILABLE"].includes(state.value)) availability = "available";
      if (state.value === "OCCUPIED") availability = "unavailable";
    }
    const details = { availability };
    if (availability !== "unknown" && stateStamp < pointStamp) details.availability_expires_at = stateStamp + maxAge;
    const pair = [coordinate(position?.value?.lon), coordinate(position?.value?.lat)];
    yield { stamp: Math.max(stateStamp, pointStamp), pointStamp, pair, vehicleId, details };
  }
}

function normalize(document, source, now, motionSecret) {
  const maxAge = source.max_age_seconds;
  const points = new Map();
  let updated = -Infinity;
  if (source.format === "hk-taxi-fleet" || source.format === "merano-taxi") {
    const reports = source.format === "hk-taxi-fleet" ? hongKongReports(document, now, maxAge) : meranoReports(document, now, maxAge);
    for (const { stamp, pointStamp = stamp, pair, vehicleId, details } of reports) {
      if (!isCurrent(stamp, now, maxAge)) continue;
      updated = Math.max(updated, stamp);
      if (!isCurrent(pointStamp, now, maxAge)) continue;
      const properties = { ...details, observed_at: pointStamp, expires_at: pointStamp + maxAge };
      if (typeof vehicleId === "string" && vehicleId.length > 0 && vehicleId.length <= 64) {
        // A short-lived token matches observations without publishing the fleet's identifier.
        properties.motion_id = createHmac("sha256", motionSecret)
          .update(JSON.stringify([source.id, Math.floor(pointStamp / 300), vehicleId]))
          .digest("base64url").slice(0, 20);
      }
      addPoint(points, source, pair, properties);
    }
  } else {
    if (document?.type !== "FeatureCollection" || !Array.isArray(document.features)) throw new Error("Invalid GeoJSON feed");
    // The snapshot timestamp can be at collection level or on the upstream MultiPoint feature.
    updated = parseStamp(document.observed_at ?? document.features[0]?.properties?.timestamp);
    const occurrences = new Map();
    for (const feature of document.features) {
      const geometry = feature?.geometry;
      const reported = feature?.properties?.availability ?? source.default_availability;
      const details = { availability: availabilityStates.includes(reported) ? reported : "unknown" };
      if (geometry?.type === "Point") addPoint(points, source, geometry.coordinates, details);
      if (geometry?.type === "MultiPoint" && Array.isArray(geometry.coordinates)) {
        // A publisher count matching the coordinate list gives repeated coordinates taxi-level meaning.
        const counted = feature.properties?.taxi_count === geometry.coordinates.length;
        for (const pair of geometry.coordinates) addPoint(points, source, pair, details, counted ? occurrences : undefined);
      }
    }
  }
  if (!isCurrent(updated, now, maxAge)) return null;
  return { updated, expires: updated + maxAge, points: [...points.values()] };
}

async function readJson(response) {
  if (!response.body) throw new Error("Missing response body");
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
  const motionSecret = randomBytes(32);
  const snapshots = new Map();
  const inFlight = new Map();
  async function snapshot(source) {
    const previous = snapshots.get(source.id);
    if (previous?.retryAt > clock()) return previous;
    if (inFlight.has(source.id)) return inFlight.get(source.id);
    const refresh = (async () => {
      let next, issue = "request-failed";
      try {
        const upstream = await fetchImpl(source.url, { redirect: "error", signal: AbortSignal.timeout(8000), headers: { Accept: "application/json", "User-Agent": "OpenTaxiData/0.1" } });
        if (!upstream.ok) {
          if ([401, 403].includes(upstream.status)) issue = "access-denied";
          if (upstream.status === 429) issue = "rate-limited";
          const value = [429, 503].includes(upstream.status) ? upstream.headers.get("Retry-After") : null;
          const retryAt = /^\d+$/.test(value ?? "") ? clock() + Number(value) : Date.parse(value ?? "") / 1000;
          next = { ...previous, issue, retryAt: Math.max(clock() + source.interval_seconds, retryAt || 0) };
          await upstream.body?.cancel().catch(() => {});
        } else {
          issue = "invalid-data";
          const normalized = normalize(await readJson(upstream), source, clock(), motionSecret);
          next = { ...(normalized ?? { ...previous, issue: "no-recent-data" }), retryAt: clock() + source.interval_seconds };
        }
      } catch {
        next = { ...previous, issue, retryAt: clock() + source.interval_seconds };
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
    const availability = url.searchParams.get("availability") ?? "available";
    if (availability !== "all" && !availabilityStates.includes(availability)) {
      return Response.json({ error: "Use availability=all, available, unavailable or unknown" }, { status: 400, headers: HEADERS });
    }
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
    let firstPointExpiry = Infinity;
    const coverage = selected.map(({ url: _url, interval_seconds: _interval, max_age_seconds: _age, format: _format,
      default_availability: _default, ...source }, index) => {
      const data = current[index];
      const recent = data.expires > now;
      if (recent) for (const feature of data.points) {
        const pointExpiry = feature.properties.expires_at ?? data.expires;
        if (pointExpiry > now && (!bounds || inside(feature.geometry.coordinates, bounds))) {
          const point = withCurrentAvailability(feature, now);
          // A status expiring can add a point to the result of an unknown-only query.
          const statusExpiry = point.properties.availability_expires_at ?? Infinity;
          firstPointExpiry = Math.min(firstPointExpiry, statusExpiry);
          if (availability === "all" || point.properties.availability === availability) {
            features.push(point);
            firstPointExpiry = Math.min(firstPointExpiry, pointExpiry);
          }
        }
      }
      return { ...source, status: recent ? data.issue ? "stale" : "fresh" : "unavailable", issue: data.issue,
        observed_at: data.updated ?? null, expires_at: data.expires ?? null };
    });
    const body = JSON.stringify({ type: "FeatureCollection", features, sources: coverage });
    if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) {
      return Response.json({ error: "Request a smaller bbox" }, { status: 413, headers: HEADERS });
    }
    const nextRefresh = Math.min(now + 60, ...current.map(data => data.retryAt));
    const expires = Math.min(...coverage.filter(source => source.expires_at > now).map(source => source.expires_at));
    const ttl = Math.max(0, Math.floor(Math.min(expires, firstPointExpiry, nextRefresh) - now));
    return new Response(body, { headers: { ...HEADERS, "Content-Type": "application/geo+json; charset=utf-8",
      "Netlify-CDN-Cache-Control": `public, s-maxage=${ttl}, durable` } });
  };
}
