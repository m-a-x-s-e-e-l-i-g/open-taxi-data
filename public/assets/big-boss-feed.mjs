import { addPoint, hongKongReports } from "./observations.mjs";

const source = {
  id: "hk-big-boss",
  name: "Hong Kong · Big Boss Taxi (map only)",
  bounds: [113.81, 22.14, 114.45, 22.58],
  documentation: "https://data.gov.hk/en-data/dataset/big-boss-taxi-tis_42-taxi-fleet-information-bbt",
  license_url: "https://data.gov.hk/en/terms-and-conditions",
  attribution: "Taxi Fleet Information © Big Boss Taxi · HKSAR Government / DATA.GOV.HK"
};
const url = "https://data.bigboss.hk/api/opendata/get_data/all";
const maxAge = 180;
let nextPoll = 0;
let snapshot = { source: { ...source, status: "unavailable", observed_at: null, expires_at: null }, features: [] };

export function bigBossSnapshot(document, now) {
  let observed = -Infinity;
  const points = new Map();
  for (const { stamp, vacant, pair, details } of hongKongReports(document, now, maxAge)) {
    observed = Math.max(observed, stamp);
    if (vacant) addPoint(points, source, pair, details);
  }
  if (!Number.isFinite(observed)) return null;
  return {
    source: { ...source, status: "fresh", observed_at: observed, expires_at: observed + maxAge },
    features: [...points.values()]
  };
}

export async function refreshBigBoss() {
  const now = Date.now() / 1000;
  if (now < nextPoll) return snapshot;
  nextPoll = now + 60;
  let issue = "browser-request-failed";
  try {
    // shortcut: map-only while the operator's endpoint returns 403 to the hosted API.
    const response = await fetch(url, {
      headers: { Accept: "application/json" }, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(6000)
    });
    if ([401, 403].includes(response.status)) issue = "access-denied";
    if (response.status === 429) issue = "rate-limited";
    if (!response.ok) throw new Error("Big Boss feed unavailable");
    issue = "invalid-data";
    const body = await response.text();
    if (body.length > 2_000_000) throw new Error("Big Boss snapshot too large");
    const next = bigBossSnapshot(JSON.parse(body), Date.now() / 1000);
    if (next) {
      snapshot = next;
      return snapshot;
    }
    issue = "no-recent-data";
  } catch { /* Keep the last snapshot until its original expiry. */ }
  snapshot.source = { ...snapshot.source, issue, status: snapshot.source.expires_at > Date.now() / 1000 ? "stale" : "unavailable" };
  return snapshot;
}
