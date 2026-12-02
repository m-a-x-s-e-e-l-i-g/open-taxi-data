import { refreshBigBoss } from "./big-boss-feed.mjs";
import { motionStarts } from "./taxi-motion.mjs";

const collection = features => ({
  type: "FeatureCollection",
  features: features.map(point => ({ ...point, properties: { ...point.properties, point_id: point.id } }))
});
const empty = { ...collection([]), sources: [] };
const layers = ["taxis", "taxis-moving"];
const taxiTypes = { O: "Ordinary taxi", P: "Premium taxi", W: "Wheelchair-accessible taxi" };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const list = document.querySelector("#sources");
const status = document.querySelector("#status");
const inspect = document.querySelector("#inspect-taxi");
let data = empty, apiData = empty, map, popup, selection, frame, refreshTimer, expiryTimer;
let positioned = false, refreshing = false, failed = false;

function zoomTo([west, south, east, north]) {
  map?.fitBounds([[west, south], [east, north]], { padding: 35, maxZoom: 14, duration: 0 });
}

function pointKey(point) {
  return point.properties.motion_id ?? point.id;
}

function taxiDetails(point) {
  const { properties, geometry } = point;
  const source = data.sources.find(item => item.id === properties.source);
  const panel = document.createElement("div");
  panel.className = "taxi-details";
  const title = document.createElement("h3");
  title.textContent = failed || source?.status === "stale" ? "Last reported available" : "Available taxi";
  const fields = document.createElement("dl");
  const observed = properties.observed_at ?? source?.observed_at;
  const rows = [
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
  const point = data.features.find(item => pointKey(item) === selection);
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
    for (const id of layers) {
      map.addSource(id, { type: "geojson", data: id === "taxis" ? collection(data.features) : empty });
      map.addLayer({ id, type: "circle", source: id, paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 2.5, 15, 6],
        "circle-color": "#ffc523", "circle-stroke-width": 1, "circle-stroke-color": "#342811"
      }});
      map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
    }
    map.on("click", ({ point }) => {
      const hit = map.queryRenderedFeatures([[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]], { layers })[0];
      const taxi = hit && data.features.find(item => item.id === hit.properties.point_id);
      if (taxi) showTaxi(taxi, hit.geometry.coordinates);
      else popup?.remove();
    });
    inspect.disabled = !data.features.length;
  });
} catch {
  document.querySelector("#map").textContent = "Map unavailable on this device.";
}

inspect.addEventListener("click", () => {
  const center = map.getCenter();
  let nearest, distance = Infinity;
  for (const point of data.features) {
    const meters = center.distanceTo(maplibregl.LngLat.convert(point.geometry.coordinates));
    if (meters < distance) {
      nearest = point;
      distance = meters;
    }
  }
  if (nearest) {
    popup?.remove();
    map.jumpTo({ center: nearest.geometry.coordinates, zoom: Math.max(map.getZoom(), 12) });
    showTaxi(nearest);
  }
});

function drawPoints(previous = []) {
  const main = map?.getSource("taxis");
  const motion = map?.getSource("taxis-moving");
  if (!main || !motion) return;
  cancelAnimationFrame(frame);
  inspect.disabled = !data.features.length;
  const starts = reduceMotion.matches || document.hidden ? new Map() : motionStarts(previous, data.features);
  const viewport = map.getBounds();
  const moving = data.features.filter(point => starts.has(point.id) && viewport.contains(point.geometry.coordinates)).slice(0, 180);
  function settle() {
    main.setData(collection(data.features));
    motion.setData(empty);
    syncPopup();
  }
  if (!moving.length) {
    settle();
    return;
  }
  const movingIds = new Set(moving.map(point => point.id));
  main.setData(collection(data.features.filter(point => !movingIds.has(point.id))));
  const started = performance.now();
  let lastFrame = -Infinity;
  function animate(now) {
    const progress = (now - started) / 900;
    if (progress >= 1 || reduceMotion.matches || document.hidden) {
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

function renderCoverage() {
  const message = data.features.length ? `${data.features.length.toLocaleString()} ${failed ? "last reported available" : "available taxis"}`
    : failed ? "Taxi availability is temporarily unavailable."
    : data.sources.some(source => source.expires_at > Date.now() / 1000) ? "No available taxis reported."
    : "Live feeds are temporarily unavailable.";
  if (status.textContent !== message) {
    if (data.features.length) {
      const readout = document.createElement("span");
      readout.className = "meter-value";
      readout.textContent = data.features.length.toLocaleString();
      status.replaceChildren(readout, failed ? " last reported available" : " available taxis");
    } else status.textContent = message;
  }
  for (const row of [...list.children]) {
    if (!data.sources.some(item => item.id === row.dataset.source)) row.remove();
  }
  for (const source of data.sources) {
    let row = [...list.children].find(item => item.dataset.source === source.id);
    if (!row) {
      row = document.createElement("li");
      row.dataset.source = source.id;
      const button = document.createElement("button");
      button.textContent = source.name;
      button.addEventListener("click", () => {
        popup?.remove();
        zoomTo(source.bounds);
      });
      const credit = document.createElement("small");
      const license = document.createElement("a");
      license.href = source.license_url;
      license.textContent = source.attribution;
      credit.append(license);
      row.append(button, document.createElement("small"), credit);
      list.append(row);
    }
    const isCurrent = source.expires_at > Date.now() / 1000;
    row.children[1].textContent = !isCurrent ? "Feed temporarily unavailable"
      : `${failed || source.status === "stale" ? "Last report" : "Updated"} ${new Date(source.observed_at * 1000).toLocaleTimeString()}`;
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
  data.features = data.features.filter(({ properties }) => {
    const expiry = Math.min(expiries.get(properties.source) ?? 0, properties.expires_at ?? Infinity);
    if (expiry <= now) return false;
    nextExpiry = Math.min(nextExpiry, expiry);
    return true;
  });
  drawPoints(previous);
  renderCoverage();
  if (Number.isFinite(nextExpiry)) expiryTimer = setTimeout(expirePoints, Math.max(1000, (nextExpiry - now) * 1000));
}

async function refresh() {
  if (refreshing) return;
  clearTimeout(refreshTimer);
  refreshing = true;
  try {
    const previous = data.features;
    const [api, direct] = await Promise.allSettled([
      fetch("/v1/taxis", { signal: AbortSignal.timeout(12000) }).then(async response => {
        if (!response.ok) throw new Error("Taxi feed unavailable");
        const feed = await response.json();
        if (!Array.isArray(feed.features) || !Array.isArray(feed.sources)) throw new Error("Invalid taxi feed");
        return feed;
      }),
      refreshBigBoss()
    ]);
    if (api.status === "fulfilled") apiData = api.value;
    const apiSources = api.status === "fulfilled" ? apiData.sources
      : apiData.sources.map(source => source.status === "fresh" ? { ...source, status: "stale" } : source);
    const browserFeed = direct.status === "fulfilled" ? direct.value : null;
    data = browserFeed ? {
      sources: [...apiSources, browserFeed.source],
      features: [...apiData.features, ...browserFeed.features]
    } : { sources: apiSources, features: [...apiData.features] };
    failed = api.status === "rejected" && browserFeed?.source.status !== "fresh";
    expirePoints(previous);
    if (!positioned && data.features.length) {
      const bounds = data.sources.filter(source => source.expires_at > Date.now() / 1000).map(source => source.bounds);
      zoomTo([
        Math.min(...bounds.map(box => box[0])), Math.min(...bounds.map(box => box[1])),
        Math.max(...bounds.map(box => box[2])), Math.max(...bounds.map(box => box[3]))
      ]);
      positioned = true;
    }
  } catch {
    failed = true;
    expirePoints();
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
