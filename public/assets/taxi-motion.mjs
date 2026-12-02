export function motionStarts(previous, next) {
  const recent = new Map(previous.filter(point => point.properties.motion_id)
    .map(point => [point.properties.motion_id, point]));
  const starts = new Map();
  for (const point of next) {
    const old = recent.get(point.properties.motion_id);
    if (!old || old.properties.source !== point.properties.source || old.id === point.id) continue;
    const seconds = point.properties.observed_at - old.properties.observed_at;
    if (!(seconds > 0 && seconds <= 120)) continue;
    const [lon, lat] = point.geometry.coordinates;
    const [oldLon, oldLat] = old.geometry.coordinates;
    const meters = 111200 * Math.hypot((lon - oldLon) * Math.cos(lat * Math.PI / 180), lat - oldLat);
    if (meters <= seconds * 55 + 100) starts.set(point.id, old.geometry.coordinates);
  }
  return starts;
}
