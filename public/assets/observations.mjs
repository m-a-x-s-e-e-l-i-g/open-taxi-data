export function inside([lon, lat], [west, south, east, north]) {
  return lon >= west && lon <= east && lat >= south && lat <= north;
}

export function parseStamp(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) / 1000 : NaN;
}

export function isCurrent(stamp, now, maxAge) {
  return Number.isFinite(stamp) && stamp <= now + 30 && stamp + maxAge > now;
}

export const availabilityStates = ["available", "unavailable", "unknown"];

export function withCurrentAvailability(feature, now) {
  if (!(feature.properties.availability_expires_at <= now)) return feature;
  const { availability_expires_at: _expired, ...properties } = feature.properties;
  return { ...feature, properties: { ...properties, availability: "unknown" } };
}

export function addPoint(points, source, pair, details = {}, occurrences) {
  if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite) || !inside(pair, source.bounds)) return;
  const key = `${source.id}:${pair.join(",")}`;
  let id = key;
  if (occurrences) {
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    if (occurrence > 1) id = `${key}:${occurrence}`;
  }
  const previous = points.get(id);
  if (previous && (previous.properties.expires_at ?? 0) >= (details.expires_at ?? 0)) return;
  points.set(id, { type: "Feature", id, geometry: { type: "Point", coordinates: pair }, properties: { source: source.id, ...details } });
}

export function* hongKongReports(document, now, maxAge) {
  if (!Array.isArray(document?.taxis)) throw new Error("Invalid Hong Kong taxi fleet feed");
  for (const taxi of document.taxis) {
    const stamp = parseStamp(taxi?.time_stamp);
    if (!isCurrent(stamp, now, maxAge)) continue;
    const availability = taxi.op_status === "V" ? "available" : ["O", "N"].includes(taxi.op_status) ? "unavailable" : "unknown";
    const details = { availability, observed_at: stamp, expires_at: stamp + maxAge };
    if (["O", "P", "W"].includes(taxi.taxi_type)) details.taxi_type = taxi.taxi_type;
    if (Number.isSafeInteger(taxi.passenger_cap) && taxi.passenger_cap > 0) details.passenger_capacity = taxi.passenger_cap;
    yield { stamp, pair: [taxi.long, taxi.lat], vehicleId: taxi.veh_id, details };
  }
}
