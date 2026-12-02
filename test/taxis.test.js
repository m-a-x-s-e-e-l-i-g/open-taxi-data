import assert from "node:assert/strict";
import test from "node:test";
import { createApi, readRegistry } from "../src/taxis.js";

const start = 1_800_000_000;
const [singapore] = await readRegistry();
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
  assert.equal((await (await service(request())).json()).sources[0].status, "stale");
  now += 60;
  const expired = await (await service(request())).json();
  assert.equal(expired.sources[0].status, "unavailable");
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
  assert.deepEqual(snapshot.features[0].properties, { source: "test-source" });
});
