import { createApi, readRegistry } from "../src/taxis.js";

try {
  const requested = process.argv.slice(2);
  const registry = await readRegistry();
  const unknown = requested.filter(id => !registry.some(source => source.id === id));
  if (unknown.length) throw new Error(`Unknown feed: ${unknown.join(", ")}`);
  const sources = requested.length ? registry.filter(source => requested.includes(source.id)) : registry;
  if (!sources.length) throw new Error("No API feeds are registered");

  const api = createApi(sources);
  const response = await api(new Request("https://opentaxidata.org/v1/taxis?availability=all"));
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Taxi API returned HTTP ${response.status}`);

  const counts = new Map();
  for (const { properties: { source, availability } } of result.features) {
    const count = counts.get(source) ?? { available: 0, unavailable: 0, unknown: 0 };
    count[availability]++;
    counts.set(source, count);
  }
  console.table(result.sources.map(source => ({
    feed: source.id,
    status: source.status,
    ...counts.get(source.id) ?? { available: 0, unavailable: 0, unknown: 0 },
    observed: source.observed_at === null ? "—" : new Date(source.observed_at * 1000).toISOString(),
    issue: source.issue ?? "—"
  })));
  if (result.sources.some(source => source.status !== "fresh")) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
