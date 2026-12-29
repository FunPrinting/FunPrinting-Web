# Phone app updates (APK and over-the-air)

The customer app (`customer`) and the partner phone app (`partner`) get two kinds of update:

- **New APK**: needed when native code changed. The app asks `GET /api/app/latest` and offers the download.
- **Over-the-air (OTA) JavaScript update**: no native change. expo-updates asks `GET /api/ota/manifest`
  on launch, downloads in the background and runs the new code on the next launch.

Everything is published by `FunPrinting/funprinting-mobile` CI to **GitHub Releases**. This server only
reads GitHub (cached) and answers; phones download files straight from GitHub. Same design as CampusFleet.

Code: `src/lib/mobileReleases/` (`github.ts`, `cache.ts`, `latest.ts`), `src/lib/ota/manifest.ts`,
`src/app/api/app/latest/route.ts`, `src/app/api/ota/manifest/route.ts`.

## Release contract for the mobile CI

All in `MOBILE_RELEASE_REPO` (default `FunPrinting/funprinting-mobile`). Names are exact and case-sensitive.

### Full releases (APKs)

| | |
|---|---|
| Tag | `v2.0.<run>` (`<run>` = `github.run_number`). The version shown to users is the tag without `v`, so set the app's `version` to the same `2.0.<run>`. |
| Type | Normal release: **not** draft, **not** prerelease. Drafts and prereleases are ignored. |
| Customer assets | `FunPrinting.apk` and `runtime-customer.txt` |
| Partner assets | `FunPrintingPartner.apk` and `runtime-partner.txt` |
| `runtime-<app>.txt` | The APK's runtime version: the native fingerprint, one line, e.g. output of `npx expo-updates fingerprint:generate --platform android` → `.hash`. Must equal `runtimeVersion` the APK sends (`runtimeVersion: { policy: "fingerprint" }`). At most 200 characters. |
| Release body | Release notes, shown in the app (first 4000 characters). |

A release may contain only one app. For each app the server uses the newest release (by `published_at`,
among the 50 newest releases) that has that app's APK. Without `runtime-<app>.txt` the runtime is unknown
and the server compares versions instead.

**Legacy fallback**: while the mobile repo has no such release for an app (or does not exist), the server
uses the GitHub "latest" release of `LEGACY_PARTNER_REPO` (default `FunPrinting/partner-mobile`, asset
`FunPrintingPartner.apk`) or `LEGACY_CUSTOMER_REPO` (default `FunPrinting/customer-mobile`, asset
`FunPrinting.apk`). Runtime is always unknown there (version compare).

### OTA updates

For each app and each CI run without a native change:

1. `npx expo export --platform android --output-dir dist`.
2. Build the update (CampusFleet `scripts/ota-build-update.mjs`, with `REPO = "FunPrinting/funprinting-mobile"`):
   `node scripts/ota-build-update.mjs <app> <runtimeVersion> ota-<app>-<run> dist ota-out`.
3. Create the **prerelease** `ota-<app>-<run>` (`--prerelease --latest=false`) and upload `ota-out/files/*`.
   These files are the update's assets; they must never be changed or deleted while the index lists the update.
4. One job (concurrency group `ota-index`) downloads `index.json` from the prerelease `ota-index`
   (create it if missing: `--prerelease --latest=false`), adds the new `update.json` files
   (`scripts/ota-index.mjs add index.json updates/*/update.json`) and uploads it again with `--clobber`.

The server reads `https://github.com/<repo>/releases/download/ota-index/index.json`.

`index.json` (comments for explanation only):

```jsonc
{
  "version": 1,
  "updatedAt": "2026-03-01T10:00:00.000Z",
  "updates": [
    {
      "id": "3f0c6c1e-…",              // UUID, same as manifest.id
      "app": "customer",              // customer | partner
      "platform": "android",
      "runtimeVersion": "<fingerprint>",
      "createdAt": "2026-03-01T10:00:00.000Z",  // ISO 8601, same as manifest.createdAt
      "releaseTag": "ota-customer-57",
      "manifest": "{\"id\":\"3f0c…\",…}",       // the manifest JSON as ONE string, served byte for byte
      "signature": "base64…",          // RSA-SHA256 of `manifest` with OTA_SIGNING_KEY, or null
      "disabled": false,
      "disabledAt": "…"                // set by rollback
    }
  ]
}
```

Entries missing `id`, `app`, `platform`, `runtimeVersion`, `createdAt` or `manifest` (strings) are ignored.
The server sorts by `createdAt` itself. `ota-index.mjs` keeps the 15 newest updates per app.

The manifest string follows Expo Updates v1: `{ id, createdAt, runtimeVersion, launchAsset, assets,
metadata: { app }, extra: { expoClient } }`, asset `url`s pointing at
`https://github.com/FunPrinting/funprinting-mobile/releases/download/ota-<app>-<run>/<file>`.

### Rollback

`ota-rollback.yml` (workflow_dispatch, input `app`, concurrency group `ota-index`) runs
`scripts/ota-index.mjs rollback index.json <app>`: the app's newest enabled update gets
`disabled: true` and `disabledAt: <now>`, then `index.json` is uploaded again. Within about a minute (cache):

- A phone **running** the disabled update gets `rollBackToEmbedded` and runs the APK's own code on its
  next launch. Its following check gets the newest enabled update for its runtime, if any. (expo-updates
  only switches to an update newer than the one it runs, so offering the older update directly would do nothing.)
- Other phones get the newest enabled update for their runtime. If every update for the runtime is
  disabled they get `rollBackToEmbedded` too.
- `commitTime` is the latest `disabledAt` (or the update's `createdAt` + 1 s when `disabledAt` is missing).

To re-enable, edit `index.json` (`disabled: false`) and upload it with `--clobber`.

### Code signing

Generate once (in the mobile repo, from its root):

```sh
npx expo-updates codesigning:generate \
  --key-output-directory keys \
  --certificate-output-directory certs \
  --certificate-validity-duration-years 10 \
  --certificate-common-name "FunPrinting"
```

| File | Where it lives |
|---|---|
| `certs/certificate.pem` | Committed to `funprinting-mobile`. App config: `updates.codeSigningCertificate: "./certs/certificate.pem"`, `codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" }`. |
| `keys/private-key.pem` | **Never committed** (add `keys/` to `.gitignore`). Stored as GitHub secret `OTA_SIGNING_KEY` in `funprinting-mobile` (CI signs manifests) and as `OTA_SIGNING_PRIVATE_KEY` in this server's environment (Vercel). Keep an offline copy in the team password manager. |
| `keys/public-key.pem` | Not needed by anything; may be discarded. |

The `OTA_SIGNING_PRIVATE_KEY` value may be the PEM with real newlines or one line with `\n` escapes.

Once an APK with the certificate is out, that APK refuses unsigned responses. The server then:

- signs every manifest and directive with `OTA_SIGNING_PRIVATE_KEY` when set;
- otherwise sends the CI `signature` from the index for manifests, and **204 (nothing)** for directives,
  so signed apps get no `rollBackToEmbedded` without the server key;
- also falls back to the CI signature (and logs an error) when `OTA_SIGNING_PRIVATE_KEY` is malformed.

Changing the key means a new certificate, which means a new APK (native change).

## `GET /api/ota/manifest?app=customer|partner`

Expo Updates protocol v1 (https://docs.expo.dev/technical-specs/expo-updates-1/). Set in the app config:
`updates.url = "https://funprintingstore.vercel.app/api/ota/manifest?app=<app>"`.

Request headers: `expo-protocol-version: 1` (absent is accepted), `expo-platform: android|ios`,
`expo-runtime-version`, optional `expo-current-update-id`, `expo-expect-signature`, `accept`.
`platform` and `runtime-version` query parameters are accepted as fallbacks.

Every response has `expo-protocol-version: 1`, `expo-sfv-version: 0`, `cache-control: private, max-age=0`.

| Case | Answer |
|---|---|
| Newest enabled update for app + android + runtime, and the phone does not run it | 200 `multipart/mixed`, part `manifest` (the index's `manifest` string) |
| Phone already runs it (`expo-current-update-id`, case-insensitive) | part `directive` `{"type":"noUpdateAvailable"}` |
| Phone runs a disabled update, or all updates for the runtime are disabled | part `directive` `{"type":"rollBackToEmbedded","parameters":{"commitTime":"…"}}` |
| No update for the runtime, no index yet (404), iOS, or GitHub down with nothing cached | `noUpdateAvailable` |
| `expo-expect-signature` sent and nothing can sign the part | 204, no body |
| `accept` without `multipart/mixed` (or with `q=0`) | 200 `application/json` with the manifest (signature in the `expo-signature` header), or 204 when the answer would be a directive |
| Bad `app`, platform not android/ios, missing or > 200-character runtime | 400 |
| `expo-protocol-version` other than `1` | 406 |
| Rate limited | 429 |

Part headers: `content-disposition: form-data; name="manifest|directive"`,
`content-type: application/json; charset=utf-8`, and when signing `expo-signature: sig="<base64>", keyid="main"`.

## `GET /api/app/latest?app=customer|partner&platform=android&runtime=<fingerprint>&version=<appVersion>`

`platform` defaults to `android`; `runtime` and `version` are optional. Response (always 200 apart from 400/429):

```json
{
  "success": true,
  "action": "apk",
  "latestApk": {
    "version": "2.0.57",
    "url": "https://github.com/FunPrinting/funprinting-mobile/releases/download/v2.0.57/FunPrinting.apk",
    "runtimeVersion": "<fingerprint> or null",
    "notes": "release body",
    "publishedAt": "2026-03-01T10:00:00Z",
    "size": 52428800
  },
  "ota": { "available": false, "updateId": null }
}
```

Decision rule:

1. `apk` when the latest APK's runtime and `runtime` are both known and differ; or, when either runtime
   is unknown, the latest APK's version is newer than `version` (numeric dotted compare).
2. Otherwise `ota` when an enabled OTA update exists for this app, android and exactly `runtime`
   (`ota.updateId` = newest one).
3. Otherwise `none`.

`latestApk` is `null` when there is no release anywhere. `platform` other than android: `action: none`,
`latestApk: null` (no GitHub call). GitHub unreachable or erroring with nothing cached:
`{ success: false, action: "none", latestApk: null, ota: { available: false, updateId: null }, reason }`.
Bad `app` or a parameter over 200 characters: 400 `{ success: false, error }`.

## Caching, limits, failure

- Release lists, the legacy "latest" release and `index.json` are cached 60 s; `runtime-<app>.txt`
  contents 24 h (assets never change). Upstash Redis when `UPSTASH_REDIS_REST_URL`/`TOKEN` are set
  (shared by instances, kept 7 days for stale use), plus an in-process copy. Redis calls give up after 1.5 s.
- When a refresh fails the last stored value is served however old (stale-on-error).
- GitHub API calls send `GITHUB_TOKEN` when set; downloads (`index.json`, runtime files) never do.
- Rate limit: 120 requests per minute per IP across both endpoints (`appUpdateRateLimit`). Fails open on
  Redis errors and after 1.5 s.

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `MOBILE_RELEASE_REPO` | `FunPrinting/funprinting-mobile` | Full releases, OTA prereleases, `ota-index` |
| `LEGACY_PARTNER_REPO` | `FunPrinting/partner-mobile` | Partner APK until the mobile repo has one |
| `LEGACY_CUSTOMER_REPO` | `FunPrinting/customer-mobile` | Customer APK until the mobile repo has one |
| `GITHUB_TOKEN` | none | Optional; read-only, raises the API limit to 5000/hour |
| `OTA_SIGNING_PRIVATE_KEY` | none | Signs manifests and directives (see Code signing) |

Invalid repo values (not `owner/name`) fall back to the default.
