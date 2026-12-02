const search = document.querySelector("#provider-search");
const input = document.querySelector("#provider-query");
const status = document.querySelector("#provider-status");
const results = document.querySelector("#provider-results");
const normalize = text => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const regions = [...document.querySelectorAll("[data-provider-region]")].map(section => {
  const region = section.querySelector("h2").textContent;
  const rows = [...section.querySelectorAll(".provider-row")].map(row => ({
    row, state: row.querySelector(".provider-state").dataset.state, searchable: normalize(`${region} ${row.textContent}`)
  }));
  return { section, rows };
});

function showMatches() {
  const terms = normalize(input.value.trim()).split(/\s+/);
  let matches = 0;
  for (const { section, rows } of regions) {
    let visible = 0;
    for (const { row, state, searchable } of rows) {
      row.hidden = (status.value !== "" && state !== status.value) || !terms.every(term => searchable.includes(term));
      if (!row.hidden) visible++;
    }
    section.hidden = visible === 0;
    matches += visible;
  }
  results.textContent = matches ? `${matches} ${matches === 1 ? "match" : "matches"}` : "No apps match your search.";
}

input.addEventListener("input", showMatches);
status.addEventListener("change", showMatches);
showMatches();
search.hidden = false;
