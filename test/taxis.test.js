import assert from "node:assert/strict";
import test from "node:test";
import { createApi, readRegistry } from "../src/taxis.js";
import { motionStarts } from "../public/assets/taxi-motion.mjs";
import { bigBossSnapshot } from "../public/assets/big-boss-feed.mjs";
import { coverageStatus } from "../public/assets/coverage.mjs";

const start = 1_800_000_000;
const registry = await readRegistry();
const singapore = registry.find(source => source.id === "sg-lta");
const request = (suffix = "") => new Request(`https://test.example/v1/taxis${suffix}`);

test("scopes requests to coverage and refreshes one deduplicated snapshot for overlapping views", async () => {
  let now = start, requests = 0;
  const service = createApi([singapore], { clock: () => now, fetchImpl: async url => {
    assert.equal(url, singapore.url);
    requests++;
    if (requests > 1) return new Response(null, { status: 429, headers: { "Retry-After": "200" } });
    return Response.json({ type: "FeatureCollection", features: [{ type: "Feature", id: "driver-id", properties: { timestamp: new Date(start * 1000).toISOString() },
      geometry: { type: "MultiPoint", coordinates: [[103.85, 1.30], [103.85, 1.30], [103.90, 1.33], [4, 51], [true, 1.3]] } }] });
  }});
  assert.equal((await service(request("?bbox=,1,2,3"))).status, 400);
  assert.deepEqual((await (await service(request("?bbox=4,50,6,52"))).json()).sources, []);
  assert.equal(requests, 0);
  const [whole, local] = await Promise.all([service(request()), service(request("?bbox=103.8,1.2,103.88,1.4"))]);
  const snapshot = await whole.json();
  assert.equal(requests, 1);
  assert.equal(snapshot.sources[0].status, "fresh");
  assert.equal(snapshot.features.length, 2);
  assert.equal((await local.json()).features.length, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /driver-id/);
  assert.match(whole.headers.get("Netlify-CDN-Cache-Control"), /s-maxage=60, durable/);
  now += 61;
  const delayed = (await (await service(request())).json()).sources[0];
  assert.equal(delayed.status, "stale");
  assert.equal(delayed.issue, "rate-limited");
  assert.equal(coverageStatus(delayed, { total: 2, available: 1 }, now).label, "Delayed");
  now += 60;
  const expired = await (await service(request())).json();
  assert.equal(expired.sources[0].status, "unavailable");
  assert.equal(coverageStatus(delayed, { total: 0, available: 0 }, now).label, "Offline");
  assert.equal(expired.features.length, 0);
  assert.equal(requests, 2);
});

test("one unavailable provider leaves other sources visible", async () => {
  const testSource = { ...singapore, id: "test-source", url: "https://test.example/geojson" };
  const service = createApi([singapore, testSource], { clock: () => start, fetchImpl: async url => url === singapore.url
    ? new Response(null, { status: 503 }) : Response.json({ type: "FeatureCollection", observed_at: start,
      features: [{ geometry: { type: "Point", coordinates: [103.8, 1.3] }, properties: { rider: "private" } }] }) });
  const snapshot = await (await service(request())).json();
  assert.deepEqual(snapshot.sources.map(source => source.status), ["unavailable", "fresh"]);
  assert.equal(snapshot.features.length, 1);
  assert.deepEqual(snapshot.features[0].properties, { source: "test-source", availability: "available" });
});

test("GeoJSON positions without reported availability remain usable", async () => {
  const source = { ...singapore, default_availability: undefined };
  const point = (lon, availability) => ({
    geometry: { type: "Point", coordinates: [lon, 1.3] }, properties: { availability }
  });
  const service = createApi([source], { clock: () => start, fetchImpl: async () => Response.json({
    type: "FeatureCollection", observed_at: start,
    features: [point(103.8), point(103.9, "unavailable"), point(103.85, "unrecognised"), point(103.86, "available")]
  }) });
  const data = await (await service(request("?availability=all"))).json();
  assert.deepEqual(data.features.map(feature => feature.properties.availability), ["unknown", "unavailable", "unknown", "available"]);
});

test("counted MultiPoints retain separate taxis at the same coordinates", async () => {
  const same = [103.85, 1.30];
  const coordinates = [same, same, [103.90, 1.33], [4, 51]];
  const load = async taxi_count => {
    const service = createApi([singapore], { clock: () => start, fetchImpl: async () => Response.json({
      type: "FeatureCollection", observed_at: start,
      features: [{ type: "Feature", properties: { taxi_count }, geometry: { type: "MultiPoint", coordinates } }]
    }) });
    const response = await service(request("?availability=all&bbox=103.8,1.2,103.88,1.4"));
    return (await response.json()).features;
  };
  const features = await load(coordinates.length);
  assert.deepEqual(features.map(point => point.geometry.coordinates), [same, same]);
  assert.deepEqual(features.map(point => point.id), ["sg-lta:103.85,1.3", "sg-lta:103.85,1.3:2"]);
  assert.ok(features.every(point => point.properties.availability === "available"));
  assert.equal((await load(coordinates.length - 1)).length, 1);
});

test("coverage distinguishes healthy empty, expired, unreadable and denied feeds", async () => {
  let now = start;
  let upstream = () => Response.json({ type: "FeatureCollection", observed_at: now, features: [] });
  const service = createApi([singapore], { clock: () => now, fetchImpl: async () => upstream() });
  const load = async () => (await (await service(request())).json()).sources[0];
  const live = await load();
  assert.equal(live.status, "fresh");
  assert.equal(live.issue, undefined);
  const empty = { total: 0, available: 0 };
  assert.match(coverageStatus(live, empty, now).detail, /^0 tracked · 0 available/);
  assert.equal(coverageStatus(live, empty, now).label, "Live");

  for (const [response, issue] of [
    [() => Response.json({ type: "FeatureCollection", observed_at: start, features: [] }), "no-recent-data"],
    [() => new Response("broken JSON"), "invalid-data"],
    [() => new Response(null, { status: 403 }), "access-denied"]
  ]) {
    upstream = response;
    now += 180;
    const source = await load();
    assert.equal(source.issue, issue);
    assert.equal(source.observed_at, start);
    assert.equal(coverageStatus(source, empty, now).label, "Offline");
  }
});

test("Hong Kong availability filters and bounding boxes share snapshots with per-point expiry", async () => {
  const sources = registry.filter(source => source.region === "HK");
  assert.deepEqual(sources.map(source => source.id), ["hk-amigo", "hk-joie"]);
  const { max_age_seconds: maxAge } = sources[0];
  const stamp = age => new Date((start - age) * 1000).toISOString();
  let now = start, requests = 0;
  const service = createApi([singapore, ...sources], { clock: () => now, fetchImpl: async url => {
    assert.ok(sources.some(source => source.url === url));
    requests++;
    return Response.json({ taxis: [
      { veh_id: "fleet-internal-id", op_status: "V", time_stamp: stamp(30), long: 114.17, lat: 22.31 },
      { op_status: "V", time_stamp: stamp(maxAge - 15), long: 114.19, lat: 22.32 },
      { op_status: "V", time_stamp: stamp(40), long: 114.17, lat: 22.31 },
      { op_status: "V", time_stamp: stamp(maxAge + 1), long: 114.20, lat: 22.32 },
      { op_status: "V", time_stamp: stamp(-60), long: 114.20, lat: 22.32 },
      { op_status: "V", time_stamp: stamp(1), long: 104.12, lat: 1.30 },
      { op_status: "O", time_stamp: stamp(1), long: 114.20, lat: 22.32 },
      { op_status: "N", time_stamp: stamp(1), long: 114.21, lat: 22.33 },
      { time_stamp: stamp(1), long: 114.22, lat: 22.34 },
      { op_status: "N", time_stamp: null, long: null, lat: null }
    ] });
  }});
  const hongKong = request("?bbox=113.81,22.14,114.45,22.58");
  const response = await service(hongKong);
  const snapshot = await response.json();
  assert.equal(requests, sources.length);
  assert.equal(snapshot.features.length, sources.length * 2);
  assert.ok(snapshot.features.every(feature => feature.properties.availability === "available"));
  assert.ok(snapshot.sources.every(source => source.status === "fresh"));
  assert.doesNotMatch(JSON.stringify(snapshot), /fleet-internal-id|op_status|veh_id|hk-taxi-fleet/);
  assert.match(response.headers.get("Netlify-CDN-Cache-Control"), /s-maxage=15, durable/);
  assert.equal(response.headers.get("Netlify-Vary"), "query=bbox|availability");
  assert.equal(snapshot.features[0].properties.expires_at, start + maxAge - 30);
  assert.equal((await service(request("?availability=idle"))).status, 400);
  for (const [filter, count] of [["all", 5], ["available", 2], ["unavailable", 2], ["unknown", 1]]) {
    const result = await (await service(request(`?bbox=113.81,22.14,114.45,22.58&availability=${filter}`))).json();
    assert.equal(result.features.length, sources.length * count);
    if (filter !== "all") assert.ok(result.features.every(feature => feature.properties.availability === filter));
    assert.equal(result.sources.length, sources.length);
  }
  const local = await (await service(request("?bbox=114.21,22.33,114.22,22.34&availability=unavailable"))).json();
  assert.equal(local.features.length, sources.length);

  now += 15;
  const next = await (await service(hongKong)).json();
  assert.equal(requests, sources.length);
  assert.equal(next.features.length, sources.length);
  assert.ok(next.features.every(feature => feature.geometry.coordinates[0] === 114.17));
});

test("fleet details and short-lived motion tokens connect only consecutive observations", async () => {
  const amigo = registry.find(source => source.id === "hk-amigo");
  let now = start + 60;
  let longitude = 114.17;
  const service = createApi([amigo], {
    clock: () => now,
    fetchImpl: async () => Response.json({ taxis: [{
      veh_id: "private-fleet-value", op_status: "V", time_stamp: new Date((now - 5) * 1000).toISOString(),
      long: longitude, lat: 22.31, taxi_type: "W", passenger_cap: 4
    }] })
  });
  const load = async () => (await (await service(request())).json()).features[0];
  const first = await load();
  assert.equal(first.properties.taxi_type, "W");
  assert.equal(first.properties.passenger_capacity, 4);
  assert.equal(first.properties.observed_at, now - 5);
  assert.match(first.properties.motion_id, /^[\w-]{20}$/);
  assert.doesNotMatch(JSON.stringify(first), /private-fleet-value|veh_id/);

  now += 31;
  longitude += 0.001;
  const next = await load();
  assert.equal(next.properties.motion_id, first.properties.motion_id);
  assert.deepEqual(motionStarts([first], [next]).get(next.id), first.geometry.coordinates);
  assert.equal(motionStarts([next], [first]).size, 0);
  const anonymous = { ...first, properties: { source: first.properties.source } };
  assert.equal(motionStarts([anonymous], [next]).size, 0);

  now += 300;
  const later = await load();
  assert.notEqual(later.properties.motion_id, next.properties.motion_id);
  assert.equal(motionStarts([next], [later]).size, 0);
});

test("Merano keeps a fresh position when availability is absent or expires", async () => {
  const merano = registry.find(source => source.id === "it-smart-taxi-merano");
  const iso = seconds => new Date(seconds * 1000).toISOString();
  const report = (scode, tname, mvalue, secondsAgo = 10) => ({
    scode, tname, mvalue, sactive: true, sorigin: "smart-taxi-merano",
    mvalidtime: iso(start - secondsAgo + 3600), mtransactiontime: iso(start - secondsAgo)
  });
  const coords = { lat: "46,673512", lon: "11,149236" };
  let now = start;
  const service = createApi([merano], { clock: () => now, fetchImpl: async () => Response.json({ data: [
    report("hidden-free-id", "state", "FREE"),
    report("hidden-free-id", "position", coords, 30),
    report("hidden-occupied-id", "state", "OCCUPIED"),
    report("hidden-occupied-id", "position", { ...coords, lon: "11,151" }),
    report("hidden-unstated-id", "position", { ...coords, lon: "11,154" }),
    report("hidden-stale-status-id", "state", "FREE", 200),
    report("hidden-stale-status-id", "position", { ...coords, lon: "11,155" }),
    report("hidden-expiring-status-id", "state", "OCCUPIED", 165),
    report("hidden-expiring-status-id", "position", { ...coords, lon: "11,156" }),
    report("hidden-old-id", "state", "AVAILABLE"),
    report("hidden-old-id", "position", { ...coords, lon: "11,152" }, 200),
    report("hidden-future-id", "state", "FREE"),
    report("hidden-future-id", "position", { ...coords, lon: "11,153" }, -60),
    report("hidden-wrong-origin-id", "state", "FREE"),
    { ...report("hidden-wrong-origin-id", "position", coords), sorigin: "different-origin" }
  ] }) });
  const data = await (await service(request("?bbox=10.98,46.54,11.32,46.81"))).json();
  assert.equal(data.sources[0].status, "fresh");
  assert.equal(data.features.length, 1);
  assert.deepEqual(data.features[0].geometry.coordinates, [11.149236, 46.673512]);
  assert.equal(data.features[0].properties.observed_at, start - 30);
  assert.doesNotMatch(JSON.stringify(data), /hidden-\w+-id|scode/);
  const all = await (await service(request("?availability=all"))).json();
  assert.deepEqual(all.features.map(({ properties }) => properties.availability),
    ["available", "unavailable", "unknown", "unknown", "unavailable"]);
  const unknown = await service(request("?availability=unknown"));
  assert.match(unknown.headers.get("Netlify-CDN-Cache-Control"), /s-maxage=15, durable/);
  now += 15;
  const afterStatusExpires = await (await service(request("?availability=unknown"))).json();
  assert.equal(afterStatusExpires.features.length, 3);
  const point = afterStatusExpires.features.find(feature => feature.geometry.coordinates[0] === 11.156);
  assert.equal(point.properties.expires_at, start + 170);
  assert.equal(point.properties.availability_expires_at, undefined);
});

test("the browser-only Big Boss feed includes occupied taxis and omits fleet IDs", () => {
  const taxi = (op_status, age, long, lat) => ({
    op_status, time_stamp: new Date((start - age) * 1000).toISOString(), long, lat,
    veh_id: "hidden-browser-id", taxi_type: "P", passenger_cap: 4
  });
  const { source, features } = bigBossSnapshot({ taxis: [
    taxi("V", 15, 114.17, 22.31),
    taxi("V", 20, 114.17, 22.31),
    taxi("V", 190, 114.18, 22.31),
    taxi("V", 25, 0, 0),
    taxi("O", 10, 114.18, 22.31)
  ] }, start);
  assert.equal(source.id, "hk-big-boss");
  assert.deepEqual(features.map(({ properties }) => properties.availability), ["available", "unavailable"]);
  assert.equal(features[0].properties.observed_at, start - 15);
  assert.equal(features[0].properties.taxi_type, "P");
  assert.equal(features[0].properties.passenger_capacity, 4);
  assert.doesNotMatch(JSON.stringify(features), /hidden-browser-id|veh_id|motion_id/);
  assert.equal(registry.some(item => item.id === "hk-big-boss"), false);
  assert.equal(bigBossSnapshot({ taxis: [taxi("V", 190, 114.18, 22.31)] }, start), null);
});
