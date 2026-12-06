# Cooker workspace instructions

- Canonical project checkout: this `company/apps/Cooker` directory. The owner requested consolidation on 2 November 2026. Continue ordinary frontend/backend/docs work here; do not create sibling Cooker copies or Git worktrees unless the owner explicitly requests one.
- Use `develop` for integration and `main` for releases. Use plain Git and signed-off commits. Never use `gh`. A develop source integration does not establish release or live-provider acceptance.
- Preserve the kitchen website and the application's accepted auth/DAG behavior. Keep the remaining roadmap gates explicit; source, fixture tests, live acceptance and release are separate states.
- Read the relevant Cooker maintenance skill and current project checkpoint before complex work. Ignore bundled `.claude` agents, skills and workflows; do not delete them.
- Put local consolidation/recovery receipts under `.git/local-recovery/`; do not commit credentials, environment files, generated reports or dependency trees.
- DATA can be mounted `noexec`. Native toolchains/dependency caches may live under the user's cache directory and be referenced from this checkout; they are build support, not another source checkout. Keep test execution within the current resource budget.

## Pipeline workflow

- Treat preset selection, graph editing, validation, approval, runs, and logs as the main paths for developers and agents.
- Use the shared preset catalog for the UI, REST API, and `cookerctl`. Keep preset IDs stable and keep creation separate from starting a run. Preserve authorization, immutable references, and approval checks across these entry points.
- Keep Apps/Compose and their deployment adapters available for existing workflows. Treat infrastructure consoles, cloud inventory, provider management, scheduling, notifications, analytics, and AI triage as secondary capabilities. Check current flags and consumers before changing a default.
- Use secret references in pipeline definitions and synthetic values in fixtures. Keep cleartext credentials and provider tokens out of pipeline output, examples, and agent context.
- Verify the UI and the API together when changing pipeline entry points. Start with [the pipeline guide](docs/user-guide/guides/first-pipeline.md), [the CLI guide](docs/user-guide/guides/cli.md), and [the API contract](docs/openapi.yaml). Report the exact test suite, revision, and live acceptance still required.
- Check the [release workflow](.github/workflows/release.yml) before pushing a tag. Version tags matching `v*.*.*` start artifact publishing. Reserve that workflow for the reviewed release line.
