import { refreshBigBoss } from "./big-boss-feed.mjs";
import { coverageStatus } from "./coverage.mjs";
import { availabilityStates, withCurrentAvailability } from "./observations.mjs";
import { motionStarts } from "./taxi-motion.mjs";

const collection = features => ({
  type: "FeatureCollection",
  features: features.map(point => ({ ...point, properties: { ...point.properties, point_id: point.id } }))
});
const empty = { ...collection([]), sources: [] };
const layers = ["taxis", "taxis-moving"];
const clusterLayer = "taxi-clusters";
const detailZoom = 12;
const taxiTypes = { O: "Ordinary taxi", P: "Premium taxi", W: "Wheelchair-accessible taxi" };
const availabilityLabels = { available: "Available", unavailable: "Unavailable", unknown: "Unknown" };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const list = document.querySelector("#sources");
const status = document.querySelector("#status");
const sourceRow = document.querySelector("#source-row");
const summary = document.querySelector("#feed-summary");
const coverageNotice = document.querySelector("#coverage-notice");
const inspect = document.querySelector("#inspect-taxi");
const filter = document.querySelector("#taxi-filter");
const filterStyle = getComputedStyle(filter);
const markerColor = state => filterStyle.getPropertyValue(`--taxi-${state}`).trim();
const visiblePoints = () => availability === "all" ? data.features
  : data.features.filter(point => point.properties.availability === availability);
let data = empty, apiData = empty, map, popup, selection, frame, refreshTimer, expiryTimer;
let availability = "all";
let positioned = false, refreshing = false, apiUnavailable = false;

function zoomTo([west, south, east, north]) {
  map?.fitBounds([[west, south], [east, north]], {
    padding: { top: 35, right: 35, bottom: 70, left: 35 }, maxZoom: 14, duration: 0
  });
}

function pointKey(point) {
  return point.properties.motion_id ?? point.id;
}

function taxiDetails(point) {
  const { properties, geometry } = point;
  const source = data.sources.find(item => item.id === properties.source);
  const [lon, lat] = geometry.coordinates;
  const taxisHere = visiblePoints().filter(item => item.properties.source === properties.source
    && item.geometry.coordinates[0] === lon && item.geometry.coordinates[1] === lat).length;
  const panel = document.createElement("div");
  panel.className = "taxi-details";
  const title = document.createElement("h3");
  title.textContent = source?.status === "stale" ? "Last reported taxi position" : "Taxi details";
  const fields = document.createElement("dl");
  const observed = properties.observed_at ?? source?.observed_at;
  const rows = [
    ["Taxis at this position", taxisHere > 1 ? taxisHere.toLocaleString() : null],
    ["Availability", availabilityLabels[properties.availability] ?? availabilityLabels.unknown],
    ["Source", source?.name],
    ["Vehicle", taxiTypes[properties.taxi_type]],
    ["Passenger seats", properties.passenger_capacity],
    ["Reported", observed && new Date(observed * 1000).toLocaleString()],
    ["Latitude, longitude", [...geometry.coordinates].reverse().map(value => value.toFixed(5)).join(", ")]
  ];
  for (const [label, value] of rows) {
    if (value == null) continue;
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    fields.append(term, description);
  }
  panel.append(title, fields);
  return panel;
}

function showTaxi(point, coordinates = point.geometry.coordinates) {
  popup?.remove();
  selection = pointKey(point);
  popup = new maplibregl.Popup({ className: "taxi-popup", closeOnClick: false, offset: 9 })
    .setLngLat(coordinates).setDOMContent(taxiDetails(point)).addTo(map);
}

function syncPopup() {
  if (!popup?.isOpen()) return;
  const point = visiblePoints().find(item => pointKey(item) === selection);
  if (!point) {
    popup.remove();
    return;
  }
  popup.setLngLat(point.geometry.coordinates);
  popup.getElement().querySelector(".taxi-details").replaceWith(taxiDetails(point));
}

try {
  map = new maplibregl.Map({ container: "map", style: "https://tiles.openfreemap.org/styles/liberty",
    center: [103.84, 1.35], zoom: 10, maxPitch: 0 });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
  map.once("load", () => {
    map.addSource("taxis", { type: "geojson", data: collection(visiblePoints()),
      cluster: true, clusterRadius: 60, clusterMaxZoom: detailZoom - 1 });
    map.addSource("taxis-moving", { type: "geojson", data: empty });
    for (const id of layers) {
      map.addLayer({ id, type: "circle", source: id, filter: ["!", ["has", "point_count"]], paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 7, detailZoom, 4.5, 15, 6],
        "circle-color": ["match", ["get", "availability"], "available", markerColor("available"),
          "unavailable", markerColor("unavailable"), markerColor("unknown")],
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 5, 2, detailZoom, 1],
        "circle-stroke-color": "#342811"
      }});
    }
    const clusters = ["has", "point_count"];
    map.addLayer({ id: clusterLayer, type: "circle", source: "taxis", filter: clusters, paint: {
      "circle-color": "#ffcc25",
      "circle-radius": ["step", ["get", "point_count"], 17, 25, 21, 100, 25, 1000, 29],
      "circle-stroke-width": 2.5,
      "circle-stroke-color": "#342811"
    }});
    map.addLayer({ id: "taxi-cluster-count", type: "symbol", source: "taxis", filter: clusters,
      layout: { "text-field": ["to-string", ["get", "point_count_abbreviated"]],
        "text-font": ["Noto Sans Bold"], "text-size": 13, "text-allow-overlap": true },
      paint: { "text-color": "#231f15" } });
    const clickableLayers = [...layers, clusterLayer];
    for (const id of clickableLayers) {
      map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
    }
    map.on("click", async ({ point }) => {
      const hit = map.queryRenderedFeatures([[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]],
        { layers: clickableLayers })[0];
      if (hit?.layer.id === clusterLayer) {
        popup?.remove();
        const zoom = await map.getSource("taxis").getClusterExpansionZoom(hit.properties.cluster_id).catch(() => undefined);
        if (zoom > map.getZoom()) map.easeTo({ center: hit.geometry.coordinates, zoom, duration: reduceMotion.matches ? 0 : 450 });
        return;
      }
      const taxi = hit && visiblePoints().find(item => item.id === hit.properties.point_id);
      if (taxi) showTaxi(taxi, hit.geometry.coordinates);
      else popup?.remove();
    });
    inspect.disabled = !visiblePoints().length;
  });
} catch {
  document.querySelector("#map").textContent = "Map unavailable on this device.";
}

filter.addEventListener("change", event => {
  availability = event.target.value;
  drawPoints();
  renderCoverage(Date.now() / 1000);
});

inspect.addEventListener("click", () => {
  const center = map.getCenter();
  let nearest, distance = Infinity;
  for (const point of visiblePoints()) {
    const meters = center.distanceTo(maplibregl.LngLat.convert(point.geometry.coordinates));
    if (meters < distance) {
      nearest = point;
      distance = meters;
    }
  }
  if (nearest) {
    popup?.remove();
    map.jumpTo({ center: nearest.geometry.coordinates, zoom: Math.max(map.getZoom(), detailZoom) });
    showTaxi(nearest);
  }
});

function drawPoints(previous = []) {
  const main = map?.getSource("taxis");
  const motion = map?.getSource("taxis-moving");
  if (!main || !motion) return;
  cancelAnimationFrame(frame);
  const visible = visiblePoints();
  inspect.disabled = !visible.length;
  const starts = reduceMotion.matches || document.hidden || map.getZoom() < detailZoom
    ? new Map() : motionStarts(previous, visible);
  const viewport = map.getBounds();
  const moving = visible.filter(point => starts.has(point.id) && viewport.contains(point.geometry.coordinates)).slice(0, 180);
  function settle() {
    main.setData(collection(visible));
    motion.setData(empty);
    syncPopup();
  }
  if (!moving.length) {
    settle();
    return;
  }
  const movingIds = new Set(moving.map(point => point.id));
  main.setData(collection(visible.filter(point => !movingIds.has(point.id))));
  const started = performance.now();
  let lastFrame = -Infinity;
  function animate(now) {
    const progress = (now - started) / 900;
    if (progress >= 1 || reduceMotion.matches || document.hidden || map.getZoom() < detailZoom) {
      settle();
      return;
    }
    if (now - lastFrame >= 1000 / 30) {
      const fraction = 1 - (1 - progress) ** 3;
      motion.setData(collection(moving.map(point => {
        const from = starts.get(point.id);
        const to = point.geometry.coordinates;
        const coordinates = from.map((value, index) => value + (to[index] - value) * fraction);
        return { ...point, geometry: { type: "Point", coordinates } };
      })));
      lastFrame = now;
    }
    frame = requestAnimationFrame(animate);
  }
  animate(started);
}

function renderCoverage(now) {
  const counts = new Map();
  const totals = { available: 0, unavailable: 0, unknown: 0 };
  for (const { properties: { source, availability } } of data.features) {
    const state = availabilityStates.includes(availability) ? availability : "unknown";
    const count = counts.get(source) ?? { total: 0, available: 0 };
    count.total++;
    if (state === "available") count.available++;
    totals[state]++;
    counts.set(source, count);
  }
  const healthCounts = { live: 0, delayed: 0, offline: 0 };
  let delayedPoints = 0;
  for (const row of [...list.children]) {
    if (!data.sources.some(item => item.id === row.dataset.source)) row.remove();
  }
  for (const source of data.sources) {
    const count = counts.get(source.id) ?? { total: 0, available: 0 };
    const { state, label, detail } = coverageStatus(source, count, now);
    healthCounts[state]++;
    if (state === "delayed") delayedPoints += count.total;
    let row = [...list.children].find(item => item.dataset.source === source.id);
    if (!row) {
      row = sourceRow.content.firstElementChild.cloneNode(true);
      row.dataset.source = source.id;
      const button = row.querySelector("button");
      button.textContent = source.name;
      button.addEventListener("click", () => {
        popup?.remove();
        zoomTo(source.bounds);
      });
      const docs = row.querySelector(".source-docs");
      docs.href = source.documentation;
      docs.setAttribute("aria-label", `Provider docs for ${source.name}`);
      const license = row.querySelector(".source-license");
      license.href = source.license_url;
      license.textContent = source.attribution;
      list.append(row);
    }
    const indicator = row.querySelector(".feed-state");
    if (indicator.dataset.state !== state) {
      indicator.dataset.state = state;
      indicator.textContent = label;
    }
    const description = row.querySelector(".coverage-detail");
    if (description.textContent !== detail) description.textContent = detail;
  }
  const feedSummary = data.sources.length ? Object.entries(healthCounts).map(([state, count]) => `${count} ${state}`).join(" · ") : "";
  if (summary.textContent !== feedSummary) summary.textContent = feedSummary;
  coverageNotice.hidden = !apiUnavailable;

  const total = data.features.length;
  const taxiLabel = total === 1 ? "taxi" : "taxis";
  const meterLabel = delayedPoints === total ? `${taxiLabel} from last reports` : `${taxiLabel} tracked`;
  const shown = availability === "all" ? total : totals[availability];
  const breakdown = availability === "all"
    ? `${totals.available.toLocaleString()} available · ${totals.unavailable.toLocaleString()} unavailable · ${totals.unknown.toLocaleString()} unknown`
    : `${shown.toLocaleString()} shown · ${availabilityLabels[availability]}`;
  const note = delayedPoints > 0 && delayedPoints < total ? ` · ${delayedPoints.toLocaleString()} from delayed feeds` : "";
  const message = total ? `${total.toLocaleString()} ${meterLabel} ${breakdown}${note}`
    : healthCounts.live ? "No current taxi positions reported." : "Live taxi positions are temporarily unavailable.";
  if (status.textContent !== message) {
    if (total) {
      const readout = document.createElement("span");
      readout.className = "meter-value";
      readout.textContent = total.toLocaleString();
      const detail = document.createElement("span");
      detail.className = "meter-detail";
      detail.textContent = `${breakdown}${note}`;
      status.replaceChildren(readout, ` ${meterLabel} `, detail);
    } else status.textContent = message;
  }
}

function expirePoints(previous = []) {
  clearTimeout(expiryTimer);
  const now = Date.now() / 1000;
  const expiries = new Map(data.sources.map(source => [source.id, source.expires_at]));
  let nextExpiry = Infinity;
  for (const expiry of expiries.values()) {
    if (expiry > now) nextExpiry = Math.min(nextExpiry, expiry);
  }
  data.features = data.features.flatMap(feature => {
    const { properties } = feature;
    const expiry = Math.min(expiries.get(properties.source) ?? 0, properties.expires_at ?? Infinity);
    if (expiry <= now) return [];
    const point = withCurrentAvailability(feature, now);
    nextExpiry = Math.min(nextExpiry, expiry, point.properties.availability_expires_at ?? Infinity);
    return [point];
  });
  drawPoints(previous);
  renderCoverage(now);
  if (Number.isFinite(nextExpiry)) expiryTimer = setTimeout(expirePoints, Math.max(1000, (nextExpiry - now) * 1000));
}

async function refresh() {
  if (refreshing) return;
  clearTimeout(refreshTimer);
  refreshing = true;
  try {
    const previous = data.features;
    const [api, direct] = await Promise.allSettled([
      fetch("/v1/taxis?availability=all", { signal: AbortSignal.timeout(12000) }).then(async response => {
        if (!response.ok) throw new Error("Taxi feed unavailable");
        const feed = await response.json();
        if (!Array.isArray(feed.features) || !Array.isArray(feed.sources)) throw new Error("Invalid taxi feed");
        return feed;
      }),
      refreshBigBoss()
    ]);
    if (api.status === "fulfilled") apiData = api.value;
    apiUnavailable = api.status === "rejected";
    const apiSources = apiUnavailable ? apiData.sources.map(source => ({
      ...source, status: source.status === "unavailable" ? "unavailable" : "stale", issue: "api-unreachable"
    })) : apiData.sources;
    const browserFeed = direct.status === "fulfilled" ? direct.value : null;
    data = browserFeed ? {
      sources: [...apiSources, browserFeed.source],
      features: [...apiData.features, ...browserFeed.features]
    } : { sources: apiSources, features: [...apiData.features] };
    expirePoints(previous);
    if (!positioned && data.features.length) {
      const bounds = data.sources.filter(source => source.expires_at > Date.now() / 1000).map(source => source.bounds);
      zoomTo([
        Math.min(...bounds.map(box => box[0])), Math.min(...bounds.map(box => box[1])),
        Math.max(...bounds.map(box => box[2])), Math.max(...bounds.map(box => box[3]))
      ]);
      positioned = true;
    }
  } finally {
    refreshing = false;
    if (!document.hidden) refreshTimer = setTimeout(refresh, 30000);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(refreshTimer);
  else {
    expirePoints();
    void refresh();
  }
});
void refresh();
