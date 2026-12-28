# Maps and geocoding

Same stack as CampusFleet, without routing: MapLibre GL JS with free OpenFreeMap tiles in the browser,
and Photon → Nominatim for address search on the server. No API key, no paid calls.

## Pieces

| Need | Code | Notes |
|---|---|---|
| Map with shop / delivery point markers | `src/components/maps/FpMap.tsx` (+ `FpMapInner.tsx`) | Client only, loaded with `next/dynamic` when the box nears the viewport. Fallback: address + "Open in Google Maps / Apple Maps" |
| Pick a location | `src/components/maps/PinPicker.tsx` | Search on Enter / button only, "Use my location", tap or drag the pin; reverse lookup 600 ms after the pin rests; fills empty address fields (never what the user typed) |
| Address search | `GET /api/geo/geocode?q=` → `src/lib/geo/geocode.ts` | Photon, then Nominatim |
| Address of a pin | `GET /api/geo/reverse-geocode?lat=&lng=` | Point rounded to 4 decimals (about 11 m) |
| Pure helpers | `src/lib/maps/helpers.ts` | Unit-tested |

Used by: the order page shop map (`ShopPicker`), partner onboarding and the Shops editor (`PinPicker`), and
the shop page `/s/[code]` (still preview map + links).

MapLibre's web worker is copied to `public/vendor/maplibre-gl-worker-<version>.js` by
`scripts/copy-maplibre-worker.mjs` (runs on `predev` / `prebuild`; git-ignored). Run it once by hand if you
start `next dev` / `next build` directly instead of through npm.

## API (website, partner apps, customer app)

Public GETs. A bearer token (customer or partner app) is optional: a valid one makes the rate limit per
user, otherwise it is per IP. An invalid token is not an error.

```
GET /api/geo/geocode?q=<text, 2..200 chars>[&limit=1..10, default 5]
200 { success: true, results: [{ label, lat, lng, address: { street, city, state, zipCode } }] }

GET /api/geo/reverse-geocode?lat=<-90..90>&lng=<-180..180>
200 { success: true, result: { label, lat, lng, address: { street, city, state, zipCode } } | null }

400 { success: false, error }                bad input
429 { success: false, error, retryAfter }    20/min (geocode), 30/min (reverse) per user or IP
503 { success: false, error }                every provider failed (not cached)
```

Address fields may be empty strings. `zipCode` is whatever the provider returned (the forms keep only
6-digit PIN codes).

## Caching and limits

- Forward: Redis `geo:gc:v1:<sha>` over chain, country, viewbox, limit and the normalised query. 30 days; a
  real "no match" 1 day. Errors are never cached.
- Reverse: `geo:rgc:v1:<chain>:<country>:<lat4>,<lng4>`, 30 days; no match 1 day.
- Nominatim: one request per second for the whole app (`geo:slot:nominatim`, `SET NX PX 1000`). When the
  slot is taken (or Redis is down) Nominatim is skipped, never queued.
- Nominatim usage policy: identifying `User-Agent: FunPrinting/1.0 (<GEO_CONTACT_EMAIL>)`, no
  autocomplete (our boxes search on submit), results cached, server switchable with `NOMINATIM_URL`.
- Photon: fair use, no availability guarantee.

## Environment

| Variable | Default | |
|---|---|---|
| `PHOTON_URL` | `https://photon.komoot.io` | or `off` |
| `NOMINATIM_URL` | `https://nominatim.openstreetmap.org` | or `off` |
| `GEOCODE_COUNTRY` | `in` | Nominatim `countrycodes`; Photon results from other countries are dropped; empty = any |
| `GEOCODE_VIEWBOX` | — | `minLon,minLat,maxLon,maxLat` bias (Photon gets its centre, Nominatim the viewbox) |
| `GEO_CONTACT_EMAIL` | — | Contact in the User-Agent. Set it in production |
| `NEXT_PUBLIC_MAP_STYLE_URL` / `_DARK_URL` | OpenFreeMap `liberty` / `dark` | https only |

## Attribution

Every map shows "© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors" (never collapsed). Address
search results show "Search by OpenStreetMap".

## Content-Security-Policy

The site sends no CSP header today (`next.config.ts` sets only nosniff, Referrer-Policy and
X-Frame-Options). If one is added, maps need: `connect-src https://tiles.openfreemap.org` (style, tiles,
glyphs, sprites), `img-src https://tiles.openfreemap.org data: blob:`, `worker-src 'self' blob:`.

## Tests

`src/lib/geo/__tests__/geocode.test.ts`, `src/app/api/geo/__tests__/routes.test.ts`,
`src/lib/maps/__tests__/helpers.test.ts`, `e2e/maps.spec.ts`.
