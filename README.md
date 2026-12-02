# Open Taxi Data

An open registry and GeoJSON API for taxis available for hire. Apps can query one service while local contributors add feeds region by region.

- [Live map](https://opentaxidata.org/)
- [API documentation](https://opentaxidata.org/docs/)
- [GeoJSON API](https://opentaxidata.org/v1/taxis)
- [Feed registry](feeds/)

## Use the API

`GET /v1/taxis` returns a GeoJSON `FeatureCollection`. Add `?bbox=103.78,1.26,103.93,1.40` to limit the result to a map view. The order is west, south, east, north. Coordinates are WGS 84. Use separate queries for views that cross the antimeridian.

The `sources` array describes the feeds covering the view and carries each publisher's attribution and license link. Use `properties.source` on each point to find its source. `observed_at` and `expires_at` are Unix seconds. A missing `sources` entry for an area means there is no coverage in the registry. A `fresh` source with no points means there are no reported available taxis in the view. A `stale` source is showing its previous snapshot within its allowed lifetime. An `unavailable` source has no usable snapshot.

Poll every 30–60 seconds and remove points when their source or point expiry passes. Some feeds also include an observation time, taxi category, passenger capacity, and a short-lived anonymous motion token. Feature IDs identify coordinates. The response omits raw fleet IDs and trip history. The data retains each publisher's license. Display the corresponding attribution alongside any map that uses it.

## Coverage

- **Singapore** uses the Land Transport Authority's [Taxi Availability dataset](https://data.gov.sg/datasets/d_e25662f1a062dd046453926aa284ba64/view) under the [Singapore Open Data Licence](https://developers.data.gov.sg/open-data-licence).
- **Hong Kong** covers [Amigo](https://data.gov.hk/en-data/dataset/amigo-tis_41-taxi-fleet-information-amigo) and [Joie](https://data.gov.hk/en-data/dataset/joie-tis_43-taxi-fleet-information-joie) under the [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions). Coverage depends on the participating fleets, and only recent vacant locations are included.
- **Merano, Italy** uses the [Smart Taxi Merano feed](https://databrowser.opendatahub.com/dataset-overview/97a62bcb-334d-4e70-8062-61e2ad16ba50) from Open Data Hub under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). Each plotted taxi must have a recent available status and a recent position.

The map also reads [Big Boss Taxi](https://data.gov.hk/en-data/dataset/big-boss-taxi-tis_42-taxi-fleet-information-bbt) directly from its documented public endpoint. It appears on the map only because the endpoint returns HTTP 403 to the hosted API.

See the [coverage dashboard](https://opentaxidata.org/#coverage) for current feed health and gaps, the [Uber, Bolt and Lime findings](https://opentaxidata.org/docs/#provider-feeds), and the [Dutch fleet submission guide](https://opentaxidata.org/docs/#dutch-feeds).

## Contribute a feed

1. Add your source to the appropriate ISO 3166 region JSON file in `feeds/`. Use [Singapore's entry](feeds/sg.json) as the template.
2. Provide the public HTTPS feed URL, its geographic bounds, publisher documentation, attribution, and a license or permission that allows this project to redistribute the results.
3. Use a GeoJSON `FeatureCollection` containing `Point` or `MultiPoint` geometries for vehicles currently available for hire. Supply `observed_at` at collection level as Unix seconds or an ISO 8601 timestamp with timezone. The importer also accepts the timestamp on Singapore's MultiPoint feature and the [Hong Kong fleet format](feeds/hk.json), which uses `op_status: "V"` and per-vehicle timestamps. Describe other formats in a GitHub issue with a publisher-provided sample.
4. Open a pull request. Include an example of a recent response with any personal fields removed. Keep access credentials, driver IDs, license plates, and passenger data out of submissions.

Check a candidate from the repository root after adding its local registry entry.

```sh
npm run check:feeds -- sg-lta
```

Replace `sg-lta` with your feed ID. The checker uses the API’s parser, freshness rules, and geographic bounds and prints the status, observation time, accepted point count, and any issue. A fresh feed can report zero available taxis. Omit the IDs to check all API feeds. The command exits with an error when a checked feed fails to report fresh data. Confirm reuse permission with the publisher.

## Run and deploy

Install Node.js 22 or later. Run `npm test` and `npm start`, then open `http://localhost:8787`. Set `PORT` to change the listening port. The public deployment runs the tests and rebuilds on pushes to `main`. For your own instance, link a Netlify project and run `netlify deploy --prod`.

The source code is available under the [MIT License](LICENSE).
