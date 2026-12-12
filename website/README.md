# Cooker website

The selected B3/K1 kitchen identity, product story, two interactive workflow examples and optional pinned OGL path light. The source also retains separately labelled login/design studies for local review.

## Public build

From the repository root:

```sh
python3 website/export_public.py
python3 website/preview.py
```

Open [Home](http://127.0.0.1:4637/), [Docs](http://127.0.0.1:4637/docs#quickstart) or the [sample DAG](http://127.0.0.1:4637/workspace#pipeline/storefront). Use the clean paths in links. Vercel serves the HTML files through `cleanUrls` and redirects old `.html` bookmarks. The loopback preview supports the same public routes. A plain file server cannot resolve those paths.

The public exporter packages the landing, docs, illustrative workspace, three story images, shared assets and pinned OGL imports. It excludes local login studies, private notes, test controllers, backups and source maps. It writes a hash manifest and rejects artifacts over 100 files, 4 MiB per file or 8 MiB total. The Vercel project uses the `website` root, runs `python3 export_public.py` and serves `public-dist`.

Run `python3 website/build.py` and `python3 website/preview.py --review` for the local design-review site in `dist`, including the historical login studies and their Ready Block mark. Git ignores both output directories. Public docs and the sample workspace illustrate the workflow with browser-local data. Real authentication, builds and deployments belong to the Cooker application.

Run `python3 -B -m unittest discover -s website -p 'test_*.py'` to check the exported pages, navigation, redirects and missing routes on a temporary loopback port.

## Graphics and identity

The [B3 Soft Toque](assets/cooker-b3.svg) contains both the hat with its ember period and the full lockup with the spaced COOKER caption. Public home links reference `assets/cooker-b3.svg#b3-lockup` so the letters inherit the page’s current ink color. The standalone SVG supplies the hat-only browser icon. The public export and embedded landing also serve these same bytes at the earlier `assets/favicon.svg` URL.

In the integration checkout, synchronize approved changes to the master at `frontend/src/assets/cooker-b3.svg` and check its copies from the repository root.

```sh
python3 scripts/sync-cooker-landing.py --write
python3 scripts/sync-cooker-landing.py --check
```

Both website exporters check the copy when the app source is available. A standalone build rooted at `website/` uses the checked-in copy.

The K1 Brigade kitchen image is a 1536 × 1024 illustration. Its three registered paths support an optional same-origin OGL 1.0.11 light effect. The landing provides a pause control and respects reduced motion. The static scene links to the sample workflow in the docs and workspace. Application health and run outcomes come from the operator’s real environment.

## Workflows and delivery

The release example has two check branches. Push waits for both. The n8n example shows four services and five startup requirements. Worker waits for PostgreSQL, Redis and main. Delivery history is recorded in the [release plan](../docs/plans/2026-10-29-release-and-service-platform/PLAN.md) and [delivery record](../docs/plans/2026-10-29-release-and-service-platform/DELIVERY.md).
