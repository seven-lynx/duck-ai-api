# duck-ai-api Brand Guidelines

**Concept**: A smooth geometric rubber-duck silhouette in Mallard Gold (`#FFC83D`) with a flat horizontal Tangelo Bill (`#FF7A2F`) and a Loopback Teal (`#14B8A6`) eye ring on Deep Loopback Slate (`#0C1117`), framed symmetrically between a left Loopback Teal (`#14B8A6`) `<` API chevron bracket and a right VQD Protocol Violet (`#A78BFA`) `>` chevron bracket.

## Why It Fits

`duck-ai-api` is a local loopback (`127.0.0.1:4141`) OpenAI-compatible HTTP proxy around `duck.ai` (`/v1/models`, `/v1/chat/completions`, `/v1/images/generations`, `/health`, `/metrics`) that solves the upstream `x-vqd-hash-1` challenge and enforces a bounded `4`-active / `16`-queued concurrency gate. Framing the geometric Mallard Gold duck between a Loopback Teal (`#14B8A6`) client bracket and a VQD Protocol Violet (`#A78BFA`) upstream bracket communicates its exact role as a protocol translator while keeping its hatless, flat-billed silhouette unmistakably distinct from `Skipparr`'s bicorne-hatted pirate parrot.

## Palette

| Token | Hex | Role | Contrast / Notes |
| --- | --- | --- | --- |
| `--bg-loopback` | `#0C1117` | Deep Loopback Slate — icon tile background, duck pupil, primary wordmark on light surfaces | 17.2:1 against `#F1F5F9` (WCAG AAA) |
| `--panel-proxy` | `#151D28` | Proxy Frame Slate — elevated dark panels and social preview frame | Structural dark surface (`border: #263345`) |
| `--duck-gold` | `#FFC83D` | Mallard Gold — geometric duck body and head silhouette | 12.6:1 against `#0C1117` (WCAG AAA) |
| `--duck-shade` | `#EAB308` | Wing Fold Amber — subtle lower-wing structural contour | 10.2:1 against `#0C1117` (WCAG AAA) |
| `--bill-tangelo` | `#FF7A2F` | Tangelo Bill Orange — flat horizontal duck bill | 7.2:1 against `#0C1117` (WCAG AAA) |
| `--api-teal` | `#14B8A6` | Loopback API Teal — left `<` protocol bracket and optical eye ring (`#0F766E` on light surfaces) | 8.2:1 against `#0C1117` (WCAG AAA); `#0F766E` is 5.4:1 on `#FFFFFF` (WCAG AA) |
| `--vqd-violet` | `#A78BFA` | VQD Protocol Violet — right `>` protocol bracket (`#6D28D9` on light surfaces) | 7.1:1 against `#0C1117` (WCAG AAA); `#6D28D9` is 7.0:1 on `#FFFFFF` (WCAG AAA) |
| `--text-ice` | `#F1F5F9` | Crisp Endpoint White — primary dark-mode typography | 17.2:1 against `#0C1117` (WCAG AAA) |
| `--text-muted` | `#94A3B8` | Telemetry Slate — secondary captions and `/v1/*` route labels (`#475569` on light) | 7.1:1 against `#0C1117` (WCAG AAA) |

## Typography

- **Wordmark**: `JetBrains Mono ExtraBold` / `Cascadia Mono Bold` or `Inter ExtraBold`, set lowercase with hyphens (`duck-ai-api`, `-0.02em` tracking) with `duck` in `#0C1117` (`#FFC83D` on dark), `-ai-` in `#0F766E` (`#14B8A6` on dark), and `api` in `#6D28D9` (`#A78BFA` on dark).
- **Endpoints & Headers**: `Cascadia Mono` / `JetBrains Mono` / `Consolas` for `127.0.0.1:4141`, `/v1/chat/completions`, `/v1/images/generations`, and `x-vqd-hash-1`.

## Clear Space & Sizing

- Maintain clear space around the icon tile of at least `1/8` of the mark's width (`64px` on the `512px` master canvas).
- Use `favicon.svg` at `16px-24px` (where the `<` and `>` protocol brackets and duck silhouette are thickened for crisp `16x16` legibility).
- Use `mark.svg` from `24px` to `512px`.

## Do / Don't

- **Do** keep the three-part visual hierarchy intact: left `#14B8A6` `<` bracket, central `#FFC83D` / `#FF7A2F` geometric duck, and right `#A78BFA` `>` bracket.
- **Do** use `mark-mono.svg` (`currentColor`, `fill-rule="evenodd"`) for single-ink stamps and CLI documentation headers.
- **Don't** add pirate hats or hooked raptor beaks (`Skipparr` owns the captain parrot emblem).
- **Don't** depict cloud-hosted database icons (`duck-ai-api` binds strictly to loopback `127.0.0.1` / `::1`).

## Canonical Assets

- [`mark.svg`](mark.svg) — Primary vector mark (`512x512` viewBox, transparent outside tile)
- [`mark-mono.svg`](mark-mono.svg) — Single-ink (`currentColor`) vector mark
- [`logo.svg`](logo.svg) — Horizontal mark + wordmark lockup (`680x160` viewBox)
- [`favicon.svg`](favicon.svg) — Small-size `32x32` icon optimized for `16px` legibility
- [`icon-512.png`](icon-512.png) — `512x512` PNG product icon
- [`social-card.png`](social-card.png) — `1200x630` PNG link preview card (`social-card.svg` source)
