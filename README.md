# Open Taxi Data

An open registry and GeoJSON API for live taxi positions and reported availability. Apps can query one service while local contributors add feeds region by region.

- [Live map](https://opentaxidata.org/)
- [API documentation](https://opentaxidata.org/docs/)
- [Plain-text project guide](https://opentaxidata.org/llms.txt)
- [Public publisher feed URLs and terms](https://opentaxidata.org/docs/#public-feeds)
- [Taxi app coverage](https://opentaxidata.org/providers/)
- [GeoJSON API](https://opentaxidata.org/v1/taxis?availability=all)
- [Feed registry](feeds/)

## Use the API

`GET /v1/taxis?availability=all` returns a GeoJSON `FeatureCollection` with all current taxi positions. Each point includes `properties.availability` with `available`, `unavailable` or `unknown`. Use any of those values as the `availability` filter. Omitting it keeps the original available-only default.

Add `&bbox=103.78,1.26,103.93,1.40` to limit the result to that map view. The order is west, south, east, north. Coordinates are WGS 84. Use separate queries for views that cross the antimeridian.

The `sources` array describes the feeds covering the view and carries each publisher's attribution and license link. Use `properties.source` on each point to find its source. `observed_at` and `expires_at` are Unix seconds. A missing `sources` entry for an area means there is no coverage in the registry. A `fresh` source can have zero points that match your request. A `stale` source is showing its previous snapshot within its allowed lifetime. An `unavailable` source has no usable snapshot.

Poll every 30–60 seconds and remove points when their source or point expiry passes. If `availability_expires_at` passes first, treat that taxi’s status as unknown until the next report. Some feeds also include an observation time, taxi category, passenger capacity, and a short-lived anonymous motion token. Feature IDs identify points within a snapshot, including separately counted taxis that share coordinates. The response omits raw fleet IDs and trip history. The data retains each publisher's license. Display the corresponding attribution alongside any map that uses it.

## Coverage

- **Singapore** uses the Land Transport Authority's [Taxi Availability dataset](https://data.gov.sg/datasets/d_e25662f1a062dd046453926aa284ba64/view) under the [Singapore Open Data Licence](https://developers.data.gov.sg/open-data-licence). LTA publishes positions for available taxis.
- **Hong Kong** covers [Amigo](https://data.gov.hk/en-data/dataset/amigo-tis_41-taxi-fleet-information-amigo) and [Joie](https://data.gov.hk/en-data/dataset/joie-tis_43-taxi-fleet-information-joie) under the [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions). The all-taxis view includes fresh positions for vacant, occupied and out-of-service vehicles where the fleet reports them.
- **Merano, Italy** uses the [Smart Taxi Merano feed](https://databrowser.opendatahub.com/dataset-overview/97a62bcb-334d-4e70-8062-61e2ad16ba50) from Open Data Hub under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). A fresh position can appear even when there is no current status report.

The map also reads [Big Boss Taxi](https://data.gov.hk/en-data/dataset/big-boss-taxi-tis_42-taxi-fleet-information-bbt) directly from its documented public endpoint. It appears on the map only because the endpoint returns HTTP 403 to the hosted API.

See the [coverage dashboard](https://opentaxidata.org/#coverage) for current feed health and gaps, the [taxi app directory](https://opentaxidata.org/providers/) for provider access and documented limits, and the [Dutch fleet submission guide](https://opentaxidata.org/docs/#dutch-feeds).

## Contribute a feed

1. Add your source to the appropriate ISO 3166 region JSON file in `feeds/`. Use [Singapore's entry](feeds/sg.json) as the template.
2. Provide the public HTTPS feed URL, its geographic bounds, publisher documentation, attribution, and a license or permission that allows this project to redistribute the results.
3. Use a GeoJSON `FeatureCollection` with `Point` or `MultiPoint` geometries for current taxi positions. Supply `observed_at` at collection level as Unix seconds or an ISO 8601 timestamp with timezone. Set each feature’s `properties.availability` where known. All points within one MultiPoint share its status. A MultiPoint with `properties.taxi_count` matching the coordinate count keeps one record per reported taxi, including taxis with identical coordinates. The registry’s optional `default_availability` applies when the feed guarantees a single availability state, as in Singapore. The importer also accepts the timestamp on Singapore’s MultiPoint feature and the [Hong Kong fleet format](feeds/hk.json). Describe other formats in a GitHub issue with a publisher-provided sample.
4. Open a pull request. Include an example of a recent response with any personal fields removed. Keep access credentials, driver IDs, license plates, and passenger data out of submissions.

Check a candidate from the repository root after adding its local registry entry.

```sh
npm run check:feeds -- sg-lta
```

Replace `sg-lta` with your feed ID. The checker uses the API’s parser, freshness rules, and geographic bounds and prints feed status, observation time, counts by availability, and any issue. Omit the IDs to check all API feeds. The command exits with an error when a checked feed fails to report fresh data. Confirm reuse permission with the publisher.

## Run and deploy

Install Node.js 22 or later. Run `npm test` and `npm start`, then open `http://localhost:8787`. Set `PORT` to change the listening port. The public deployment runs the tests and rebuilds on pushes to `main`. For your own instance, link a Netlify project and run `netlify deploy --prod`.

The source code is available under the [MIT License](LICENSE).
