# 14 · API Reference

Use the [OpenAPI 3.1 contract](../openapi.yaml) for the versioned REST API. The tables below
summarize common operations and selected system routes. The contract covers all registered
`/api/v1` methods and paths, including routes that require a configured provider or local auth.

When adding a route, update its path parameters, request and response shapes, authorization
and failure cases in the same change. Run the following from the repository root.

```sh
cd backend
go test ./internal/server -run '^TestOpenAPIV1Routes$'
```

The [router test](../../backend/internal/server/openapi_test.go) compares the contract with the
registered Gin routes in both directions and exercises access checks in memory. A match proves
that the operation is documented. Use the handler tests to verify the payload and provider behavior.
The [router](../../backend/internal/server/router.go) defines the routes. The generated Swagger
files under `backend/docs/api` cover selected handlers.

## Conventions

- **Base path:** all authenticated endpoints are under `/api/v1`. WebSocket endpoints are under `/ws`.
  Webhooks and health/version/metrics are at the root.
- **Auth column:**
  | Symbol | Meaning |
  |---|---|
  | 🔓 | Unauthenticated (webhooks self-authenticate via HMAC) |
  | 🔑 | Valid Bearer token required (any authenticated user / `viewer`+) |
  | ✏️ | **writeRole** — `operator` or `admin` |
  | 🛡️ | **admin + MFA** (`adminRole` + `RequireMFA`) |
  | 🛠️ | **admin** only (no MFA) |
- **Extra gates:** ⏱️ = rate-limited (expensive route) · ♻️ = honors `Idempotency-Key` · 🔐 = additional
  fine-grained permission check (`RequirePermission`) · 🚦 = governance admission hook · ‡ = role
  enforced **in-handler**, not by route middleware.
- Most errors include an `error` message. Check the operation for structured fields and empty
  responses. On a version conflict, fetch the latest resource before retrying. For throttled
  requests, use the returned `Retry-After` header when present.
- The authenticated API group uses audit middleware. Method discovery, local signup and
  sign-in are registered outside that group.

---

## Health, version & metrics

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | 🔓 | Liveness (alias) |
| GET | `/health/live` | 🔓 | Liveness probe |
| GET | `/health/ready` | 🔓 | Readiness probe (checks store/redis) |
| GET | `/version` | 🔓 | Build version / SHA / time |
| GET | `/metrics` | 🔓 | Prometheus metrics (currently unauthenticated) |

## Authentication

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/auth/methods` | 🔓 | Which auth modes are enabled (OIDC / local) |
| GET | `/api/v1/capabilities` | 🔑 | Optional-feature discovery (`{aiTriage}`) |
| POST | `/api/v1/auth/local/signup` | 🔓 | Local email and password signup when allowed. The first account becomes admin. |
| POST | `/api/v1/auth/local/signin` | 🔓 | Exchange email and password for a JWT, expiry and user details. |
| GET | `/api/v1/auth/local/me` | 🔑 | Current local-auth user (only if local auth enabled) |

## Git provider webhooks

All 🔓 but **HMAC/token-verified** per provider; all ♻️ idempotent (`X-GitHub-Delivery` fallback).

| Method | Path | Description |
|---|---|---|
| POST | `/webhooks/github` | GitHub push/PR events (`X-Hub-Signature-256`) |
| POST | `/webhooks/gitlab` | GitLab events (`X-Gitlab-Token`) |
| POST | `/webhooks/bitbucket` | Bitbucket events |
| POST | `/webhooks/gitea` | Gitea events |

## Pipelines & runs

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/pipelines` | 🔑 | List pipelines |
| POST | `/api/v1/pipelines` | ✏️ | Create pipeline |
| GET | `/api/v1/pipelines/:id` | 🔑 | Get one pipeline |
| PUT | `/api/v1/pipelines/:id` | ✏️ | Update pipeline (optimistic-concurrency) |
| DELETE | `/api/v1/pipelines/:id` | 🛡️ | Delete pipeline |
| POST | `/api/v1/pipelines/:id/validate` | 🔑 | Validate the DAG (cycle/type check) |
| POST | `/api/v1/pipelines/:id/run` | ✏️ ⏱️ ♻️ 🔐 | Start a run (returns 202 + runId) |
| GET | `/api/v1/pipelines/:id/runs` | 🔑 | List runs, newest first. `?limit=` (default 50, max 200) + `?offset=` paginate; per-stage `logs` omitted from list rows — fetch a single run for logs |
| GET | `/api/v1/pipelines/:id/runs/:runId` | 🔑 | Get a run (with stage runs) |
| POST | `/api/v1/pipelines/:id/runs/:runId/cancel` | ✏️ | Cancel a running run |
| GET | `/api/v1/pipelines/:id/runs/:runId/logs/:stageId` | 🔑 | Final logs for a stage (REST) |
| GET | `/api/v1/pipelines/:id/runs/:runId/diff` | 🔑 | Diff a run vs last-success (or `?against=<runId>`) |
| POST | `/api/v1/pipelines/:id/runs/:runId/stages/:stageId/triage` | ✏️ ⏱️ | AI failure triage (opt-in; advisory only; 503 when disabled) |
| GET | `/api/v1/pipelines/:id/analytics` | 🔑 | Stage-duration + success-rate analytics (`?runs=`, default 30) |
| POST | `/api/v1/pipelines/from-template/:id` | ✏️ | Create a pipeline from a catalog template |
| POST | `/api/v1/pipelines/:id/runs/:runId/promote` | ✏️ | Promote a run to the next environment |
| POST | `/api/v1/pipelines/:id/runs/:runId/approve` | 🔑 ‡ | Approve a manual promotion gate. **No route-level role gate**; the handler requires **admin or approver** via `CanApprovePromotion` |
| GET | `/api/v1/pipelines/:id/runs/:runId/env-status` | 🔑 | Per-environment status of a run |

## Apps

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/apps` | 🔑 | List apps |
| POST | `/api/v1/apps` | ✏️ | Create app |
| POST | `/api/v1/apps/detect-build` | ✏️ ⏱️ | Pre-import build detection: shallow-clone `{githubRepo, branch}` → `{plan, suggestedRecipe}` (New-App wizard) |
| GET | `/api/v1/apps/:id` | 🔑 | Get app |
| PUT | `/api/v1/apps/:id` | ✏️ | Update app |
| DELETE | `/api/v1/apps/:id` | 🛡️ | Delete app |
| POST | `/api/v1/apps/:id/deploy` | ✏️ ⏱️ ♻️ 🚦 | Build → push → deploy the app |
| GET | `/api/v1/apps/:id/deploys` | 🔑 | Deploy/rollback history (newest first, `?limit=`) |
| POST | `/api/v1/apps/:id/rollback` | ✏️ ⏱️ ♻️ 🚦 | Re-deploy a previous image (deploy-only; k8s targets) |
| GET | `/api/v1/apps/:id/drift` | ✏️ | Live-cluster image vs last shipped (on-demand) |
| PUT | `/api/v1/apps/:id/webhook` | 🛡️ 🔐 | Set the app's webhook secret |

## Environments & secrets

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/environments` | 🔑 | List environments |
| POST | `/api/v1/environments` | ✏️ | Create environment |
| PUT | `/api/v1/environments/:id` | ✏️ | Update environment |
| DELETE | `/api/v1/environments/:id` | 🛡️ | Delete environment |
| GET | `/api/v1/environments/:id/secrets/:key` | 🛡️ 🔐 | Reveal a secret value |
| PUT | `/api/v1/environments/:id/secrets/:key` | 🛡️ | Set a secret |
| DELETE | `/api/v1/environments/:id/secrets/:key` | 🛡️ | Delete a secret |
| POST | `/api/v1/environments/:id/secrets/promote` | 🛡️ | Promote secrets to the next env (KeepSave; DB backend → 501) |

## Docker

Standalone Docker inventory lists return empty arrays in this build. The console inspection
and mutation operations below return HTTP 501 for valid requests. Compose file operations
and [pipeline execution](05-extension-points.md) follow separate paths.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/docker/images` | 🔑 | List images (empty list) |
| GET | `/api/v1/docker/images/:id` | 🔑 | Inspect image (501) |
| POST | `/api/v1/docker/images/build` | ✏️ ⏱️ | Build an image (501) |
| DELETE | `/api/v1/docker/images/:id` | 🛠️ | Remove an image (501) |
| GET | `/api/v1/docker/containers` | 🔑 | List containers (empty list) |
| POST | `/api/v1/docker/containers` | ✏️ | Create a container (501) |
| POST | `/api/v1/docker/containers/:id/stop` | ✏️ | Stop a container (501) |
| DELETE | `/api/v1/docker/containers/:id` | 🛠️ | Remove a container (501) |
| GET | `/api/v1/docker/containers/:id/logs` | 🔑 | Container logs (501) |
| POST | `/api/v1/docker/compose/parse` | 🔑 | Parse a compose file → topology graph |
| PUT | `/api/v1/docker/compose/services/:name` | ✏️ | Update a compose service |
| GET | `/api/v1/docker/networks` | 🔑 | List networks (empty list) |
| POST | `/api/v1/docker/networks` | ✏️ | Create network (501) |
| GET | `/api/v1/docker/networks/:id` | 🔑 | Get network (501) |
| DELETE | `/api/v1/docker/networks/:id` | 🛠️ | Delete network (501) |
| POST | `/api/v1/docker/networks/:id/connect` | ✏️ | Connect a container to a network (501) |
| GET | `/api/v1/docker/volumes` | 🔑 | List volumes (empty list) |
| POST | `/api/v1/docker/volumes` | ✏️ | Create volume (501) |
| GET | `/api/v1/docker/volumes/:name` | 🔑 | Get volume (501) |
| DELETE | `/api/v1/docker/volumes/:name` | 🛠️ | Delete volume (501) |

## Kubernetes

Reads use the configured cluster client and require an operator or admin. The four console
writes below return HTTP 501 for valid requests. Pipeline deployment adapters have their own
execution path and permissions.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/kubernetes/namespaces` | ✏️ | List namespaces |
| GET | `/api/v1/kubernetes/workloads` | ✏️ | List workloads `?namespace=` |
| GET | `/api/v1/kubernetes/workloads/:ns/:kind/:name` | ✏️ | Get a workload |
| POST | `/api/v1/kubernetes/workloads/:ns/:kind/:name/scale` | ✏️ | Scale a workload (501) |
| POST | `/api/v1/kubernetes/workloads/:ns/:kind/:name/restart` | ✏️ | Rolling restart (501) |
| GET | `/api/v1/kubernetes/pods/:ns/:name/logs` | ✏️ | Pod logs |
| POST | `/api/v1/kubernetes/apply` | ✏️ | Apply a manifest (501) |
| DELETE | `/api/v1/kubernetes/:ns/:kind/:name` | 🛠️ | Delete a resource (501) |

## Registry

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/registry/repositories` | 🔑 | List repositories |
| GET | `/api/v1/registry/:name/tags` | 🔑 | List tags for a repo |
| GET | `/api/v1/registry/:name/manifests/:ref` | 🔑 | Get a manifest |
| GET | `/api/v1/registry/:name/referrers/:digest` | 🔑 | OCI referrers for a digest |
| POST | `/api/v1/registry/push` | ✏️ | Push an image |
| POST | `/api/v1/registry/pull` | ✏️ | Pull an image |

## Hosts

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/hosts` | 🔑 | List hosts |
| POST | `/api/v1/hosts` | ✏️ | Register a host |
| GET | `/api/v1/hosts/:id` | 🔑 | Get host |
| PUT | `/api/v1/hosts/:id` | ✏️ | Update host |
| DELETE | `/api/v1/hosts/:id` | 🛡️ | Delete host |

## Templates (catalog)

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/templates` | 🔑 | List pipeline templates |
| GET | `/api/v1/templates/:id` | 🔑 | Get a template |

## Settings

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/v1/settings/registries` | 🔑 | List registry configs |
| POST | `/api/v1/settings/registries` | 🛡️ | Add registry config |
| DELETE | `/api/v1/settings/registries/:id` | 🛡️ | Delete registry config |
| GET | `/api/v1/settings/clusters` | 🔑 | List cluster configs |
| POST | `/api/v1/settings/clusters` | 🛠️ | Add cluster config |
| POST | `/api/v1/settings/secrets/test` | 🛡️ | Probe secrets-backend connectivity (reveals backend kind + reachability only, never values) |

## Admin catalogs

All under `/api/v1/admin`, all 🛡️ (admin + MFA).

| Method | Path | Description |
|---|---|---|
| POST | `/api/v1/admin/templates` | Create template |
| PUT | `/api/v1/admin/templates/:id` | Update template |
| DELETE | `/api/v1/admin/templates/:id` | Delete template |
| GET | `/api/v1/admin/schedules` | List schedules |
| GET | `/api/v1/admin/schedules/:id` | Get schedule |
| POST | `/api/v1/admin/schedules` | Create schedule |
| PUT | `/api/v1/admin/schedules/:id` | Update schedule |
| DELETE | `/api/v1/admin/schedules/:id` | Delete schedule |
| GET | `/api/v1/admin/notification-targets` | List notification targets |
| GET | `/api/v1/admin/notification-targets/:id` | Get notification target |
| POST | `/api/v1/admin/notification-targets` | Create notification target |
| PUT | `/api/v1/admin/notification-targets/:id` | Update notification target |
| DELETE | `/api/v1/admin/notification-targets/:id` | Delete notification target |
| GET | `/api/v1/admin/audit` | Query the audit trail (`?from&to&user&method&path&limit&offset`; db sink) |

## Real-time (WebSocket)

First obtain a single-use 60s ticket, then connect with `?ticket=<value>` (see
[07-realtime-and-concurrency.md](07-realtime-and-concurrency.md)).

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/v1/ws-tickets` | 🔑 | Issue a single-use WebSocket ticket (`{ticket, expires_at}`) |
| GET | `/ws/pipeline-run/:runId` | 🎫 ticket | Stream a pipeline run's status |
| GET | `/ws/app-run/:runId` | 🎫 ticket | Stream an app-deploy run |
| GET | `/ws/docker/build/:buildId` | 🎫 ticket | Stream a standalone image build |
| GET | `/ws/runs/:runId/stages/:stageId/logs` | 🎫 ticket | Stream live stage logs |
| GET | `/ws/kubernetes/watch?namespace=&resource=` | 🎫 ticket | Stream K8s resource changes |

## Static / SPA

| Method | Path | Description |
|---|---|---|
| GET | `/assets/*` | Embedded SPA static assets |
| (any) | `*` (NoRoute) | Serves the SPA `index.html` (client-side routing) |

---

## Trace a project without starting a deployment

1. Read `GET /api/v1/integrations/vercel`. Use the selected connection and the supplied
   `catalogPipelineId` to identify the project. Saved inventory can predate the most recent attempt.
2. Open `GET /api/v1/catalog/pipelines/{id}`. Check `management`, `capabilities` and `freshness`.
   A provider flow is an inspection view. Use a native pipeline ID for execution.
3. An administrator can compare `GET /api/v1/admin/integrations/vercel/dependencies` with the
   same observation time and production deployment. Service evidence and storage bindings can
   have different timestamps. `GET /api/v1/admin/system/storage` describes Cooker's own store.
4. For a native workflow, read `GET /api/v1/pipelines/{id}/runs/{runId}/stage-approvals`.
   Deciding a gate requires an approver or admin. Inspect the returned gate and the final run
   state separately.

A manual Vercel refresh changes Cooker's saved inventory. Check the returned connection's
`lastSuccessAt`, `syncError` and `retryAt` before interpreting a 200 response as a fresh observation.
