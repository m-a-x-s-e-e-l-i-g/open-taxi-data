const issueLabels = new Map([
  ["access-denied", "Provider denied access"],
  ["rate-limited", "Provider is limiting requests"],
  ["request-failed", "Provider request failed"],
  ["browser-request-failed", "Couldn’t load the feed in this browser"],
  ["api-unreachable", "Couldn’t refresh from Open Taxi Data"],
  ["invalid-data", "Provider returned unreadable data"],
  ["no-recent-data", "Provider has no recent reports"]
]);

export function coverageStatus(source, { total, available }, now) {
  const state = source.status === "unavailable" || !(source.expires_at > now) ? "offline"
    : source.status === "stale" ? "delayed" : "live";
  const label = { live: "Live", delayed: "Delayed", offline: "Offline" }[state];
  const detail = [];
  if (state !== "live") detail.push(issueLabels.get(source.issue) ?? "No recent data");
  if (state !== "offline") {
    detail.push(`${total.toLocaleString()} ${state === "live" ? "tracked" : "last reported"} · ${available.toLocaleString()} available`);
  }
  if (Number.isFinite(source.observed_at)) {
    const stamp = new Date(source.observed_at * 1000);
    const time = stamp.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    const dateTime = stamp.toDateString() === new Date(now * 1000).toDateString() ? time : stamp.toLocaleString();
    detail.push(`${state === "live" ? "Updated" : "Last report"} ${dateTime}`);
  }
  return { state, label, detail: detail.join(" · ") };
}
