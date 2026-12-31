# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries before `0.0.7` were tagged in the upstream history this fork carries and
predate this file; the comparison link at the foot of the page lists them.

Each tag also has one note under [`docs/releases/`](docs/releases/), naming the tag,
its date and the commits it shipped. The tags are cut and no GitHub release is
published for them: opening a release, and its text, is an owner decision.

## [Unreleased]

Work merged into this fork since the upstream `v0.0.7` tag. Nothing here is on
the npm registry yet: the published package is still upstream's `0.0.7`.

### Added

- A test runner, fake-upstream fixture, lint/build scripts and typed error
  mapping, so the fork passes its own suite.
- `--print-config` plus file, environment and flag configuration with a
  loopback-only host guard.
- `GET /health` with version, model count and queue depth.
- A bounded session store with a 30-minute idle TTL, a refresh on upstream
  `418`/`429`, and a 4-request concurrency queue with a 16-request waiting
  limit.
- SSE streaming with abort handling, inline image parsing and
  `POST /v1/images/generations`.
- Optional bearer auth, a CORS allowlist, redacted request logs and
  `GET /metrics` queue and session gauges.
- A solver for the duck.ai `x-vqd-hash-1` challenge, measured against the live
  endpoint on 2026-12-22, so chat and image requests answer `200` on the current
  upstream.
- Fleet integration: an OpenClaw provider fragment, a dependency-free chat
  client, a Calotype image backend and the fleet usage guide.
- A free image-provider pool: `pool/image` with failover, `Retry-After` cooldown
  and per-provider metadata, `<provider>/<model>` pinning for `pollinations` and
  `cloudflare`, pool counts in `/health`, and pinned models in `/v1/models`.
- `scripts/bench-pool.mjs`, a repeatable free-provider benchmark with an offline
  fixture.
- `docs/user-guide.md`, this changelog, and a README that opens on the project
  instead of on working notes.

### Changed

- `/v1/models`, `/v1/chat/completions` and `/v1/images/generations` keep their
  unprefixed aliases for tools that call without the prefix.
- README limits, safety controls and start commands now match the source.
- `package.json` names this fork, `seven-lynx/duck-ai-api`, in its `homepage`,
  `bugs` and `repository` fields instead of the upstream repository it is
  forked from, so a reader of the package metadata and a report filed from it
  arrive at the tree the package is built from. The README still records the
  upstream relationship.
- The README's quickstart starts from a checkout. Its `npx duck-ai-api@latest`
  line now sits under a heading that says the npm package is upstream's
  `0.0.7`, because that command never installed this tree.
- `docs/plan.md` states a status on every roadmap phase and every row, each
  naming the segment that settled it, so the roadmap answers what is done and
  not only what was planned. `test/phase-status.test.ts` fails when a row keeps
  a status a later segment has overtaken.

### Fixed

- The first `418`/`429` response body is cancelled before the session refresh.
- An upstream stream that ends without `[DONE]` no longer hangs the client.
- An image that arrives as a URL is returned instead of failing the request.
- The upstream stream and error contract have route-level tests.
- The repository has a pull request template at
  `.github/PULL_REQUEST_TEMPLATE.md`, so a body carries the same sections every
  time instead of being copied from the last pull request.

### Security

- `hono` moves from `4.7.4` to `4.13.28` and `srvx` from `0.1.4` to `0.11.22`,
  clearing every advisory `pnpm audit --prod --audit-level high` reported on
  2026-12-31: five high-severity Hono advisories, the newest being
  GHSA-88fw-hqm2-52qc where the CORS middleware reflects any origin when
  `origin` defaults to the wildcard, plus GHSA-p36q-q72m-gchr where srvx could
  be bypassed by an absolute URI in the request line. This server already
  passes an explicit origin callback to `cors()`, so the wildcard case was not
  reachable here, but the resolved version was below the patch line for five
  Hono advisories. `test/dependency-floors.test.ts` now fails when either
  package drops below its patched version.

## [0.0.7] - 2025-03-08

The last version tagged in the upstream history before this fork's changes. See
the [v0.0.6...v0.0.7](https://github.com/seven-lynx/duck-ai-api/compare/v0.0.6...v0.0.7)
diff for the included commits.

## [0.0.1 - 0.0.6] - 2025-03-07

Early upstream tags, kept without individual notes. See the
[v0.0.1...v0.0.7](https://github.com/seven-lynx/duck-ai-api/compare/v0.0.1...v0.0.7)
diff.
