package server

import (
	"net/http"
	"path/filepath"

	"github.com/gin-gonic/gin"

	"github.com/santapong/cooker/internal/auth"
	"github.com/santapong/cooker/internal/governance"
	"github.com/santapong/cooker/internal/provider/vercel"
	"github.com/santapong/cooker/internal/service"
)

func (s *Server) registerRoutes() {
	preview := vercel.LandingPreview()
	s.router.GET("/landing-preview/*path", func(c *gin.Context) { preview.ServeHTTP(c.Writer, c.Request) })
	if s.localAuth != nil {
		// CWE-307: signup/signin are unauthenticated credential endpoints
		// registered on s.router OUTSIDE the /api/v1 per-user limiter, so a
		// dedicated per-source-IP limiter with a tight fixed budget runs
		// first to bound brute-force / credential-stuffing (mirroring the
		// webhook-limiter precedent below). Held on the Server so Close()
		// can stop its gc goroutine.
		lal := newRateLimiter(localAuthRateLimitPerMinute, localAuthRateLimitBurst)
		s.localAuthRateLimiter = lal
		localAuthLimit := lal.localAuthMiddleware()
		s.router.POST("/api/v1/auth/local/signup", localAuthLimit, s.localAuth.Signup)
		s.router.POST("/api/v1/auth/local/signin", localAuthLimit, s.localAuth.Signin)
	}
	s.router.GET("/api/v1/auth/methods", s.authMethods)

	api := s.router.Group("/api/v1", nativeRuntimeLogHeaders(), s.oidcMW.Handler())
	api.Use(auditMiddleware(s.audit))

	// Optional-feature discovery for the frontend (authenticated so
	// config posture isn't leaked publicly).
	api.GET("/capabilities", func(c *gin.Context) { s.handler.GetCapabilities(c) })

	h := s.handler
	api.GET("/catalog/apps", h.ListCatalogApps)
	api.GET("/catalog/apps/:id", h.GetCatalogApp)
	api.GET("/catalog/services", h.ListCatalogServices)
	api.GET("/catalog/pipelines", h.ListCatalogPipelines)
	api.GET("/catalog/pipelines/:id", h.GetCatalogPipeline)
	api.GET("/integrations/vercel", h.GetVercelView)
	api.GET("/integrations/neon", h.ListNeonConnections)
	api.GET("/integrations/neon/connections/:id", h.GetNeonConnection)
	api.GET("/integrations/vercel/landing", h.GetVercelLanding)
	api.GET("/integrations/vercel/landing/operations/:id", h.GetVercelPublication)
	api.GET("/integrations/vercel/landing/adoptions", h.ListVercelLandingAdoptions)
	api.GET("/integrations/vercel/landing/adoptions/:id", h.GetVercelLandingAdoption)
	api.GET("/integrations/vercel/landing/update-reviews", h.ListVercelLandingUpdateReviews)
	api.GET("/integrations/vercel/landing/update-reviews/:id", h.GetVercelLandingUpdateReview)
	writeRole := auth.RequireRole(auth.RoleOperator, auth.RoleAdmin)
	adminRole := auth.RequireRole(auth.RoleAdmin)
	mfa := auth.RequireMFA(s.config.OIDC.MFAACRValues...)

	var expensive gin.HandlerFunc
	switch {
	case !s.config.RateLimit.Enabled:
		expensive = func(c *gin.Context) { c.Next() }
	case s.config.RateLimit.Backend == "redis" && s.redisClient != nil:
		expensive = newRedisRateLimiter(s.redisClient, s.config.RateLimit.PerMinute, s.config.RateLimit.Burst).middleware()
	default:
		// BC-H1: store a reference so Server.Close() can stop the gc goroutine.
		rl := newRateLimiter(s.config.RateLimit.PerMinute, s.config.RateLimit.Burst)
		s.rateLimiter = rl
		expensive = rl.middleware()
	}

	pipelines := api.Group("/pipelines")
	{
		pipelines.GET("", h.ListPipelines)
		pipelines.POST("", writeRole, h.CreatePipeline)
		// Pipeline-as-code (product-plan Tier 2). Import is a create, so
		// it carries the same writeRole gate as POST /pipelines; it is a
		// static sibling of /:id (like /from-template) so Gin routes the
		// literal "import" segment ahead of the :id param. Export is
		// read-level — same (no) gate as GET /:id.
		pipelines.POST("/import", writeRole, h.ImportPipeline)
		pipelines.GET("/:id", h.GetPipeline)
		pipelines.GET("/:id/export", h.ExportPipeline)
		pipelines.PUT("/:id", writeRole, h.UpdatePipeline)
		pipelines.DELETE("/:id", adminRole, mfa, h.DeletePipeline)
		pipelines.POST("/:id/validate", h.ValidatePipeline)
		pipelines.POST("/:id/run",
			writeRole,
			auth.RequirePermission(auth.ResourcePipeline, auth.ActionInvoke),
			expensive, idempotencyMiddleware(s.idempotency), h.RunPipeline)
		pipelines.GET("/:id/runs", h.ListPipelineRuns)
		pipelines.GET("/:id/runs/:runId", h.GetPipelineRun)
		pipelines.GET("/:id/runs/:runId/stages/:stageId/runtime", h.GetNativeStageRuntime)
		pipelines.GET("/:id/runs/:runId/stages/:stageId/log-replicas", writeRole, h.GetNativeStageLogReplicas)
		pipelines.POST("/:id/runs/:runId/stages/:stageId/log-sessions", writeRole, h.OpenNativeStageLogSession)
		pipelines.GET("/:id/runs/:runId/stages/:stageId/log-sessions/:sessionId", writeRole, h.GetNativeStageLogSession)
		pipelines.GET("/:id/runs/:runId/stages/:stageId/log-sessions/:sessionId/download", writeRole, h.DownloadNativeStageLogSession)
		pipelines.DELETE("/:id/runs/:runId/stages/:stageId/log-sessions/:sessionId", writeRole, h.CloseNativeStageLogSession)
		pipelines.POST("/:id/runs/:runId/cancel", writeRole, h.CancelPipelineRun)
		pipelines.GET("/:id/runs/:runId/logs/:stageId", h.GetStageLogs)
		// Run diff (roadmap M3): compare a run against last-success (or
		// an explicit ?against=<runId>).
		pipelines.GET("/:id/runs/:runId/diff", h.GetRunDiff)
		// AI failure triage (roadmap M4): paid upstream call → same
		// rate limit as the other expensive routes.
		pipelines.POST("/:id/runs/:runId/stages/:stageId/triage", writeRole, expensive, h.TriageStage)
		// Stage-duration analytics from run history (roadmap M4).
		pipelines.GET("/:id/analytics", h.GetPipelineAnalytics)
		// Phase-2 / F4: create a pipeline from a catalog template. Same
		// writeRole gate as POST /pipelines (creating-via-template is
		// just a parameterised create).
		pipelines.POST("/from-template/:id", writeRole, h.CreatePipelineFromTemplate)
	}

	// The preset catalog is readable by any authenticated user.
	templates := api.Group("/templates")
	{
		templates.GET("", h.ListTemplates)
		templates.GET("/:id", h.GetTemplate)
	}

	// Admin CRUD for the Phase-1 + Phase-2 catalogs. All endpoints are
	// admin-only and MFA-gated; nil stores return 503 (handlers handle
	// the nil check internally so a dev-mode boot still serves the
	// rest of the API).
	admin := api.Group("/admin", adminRole, mfa)
	{
		admin.GET("/system/storage", storageHandler(h.Store))
		adminTemplates := admin.Group("/templates")
		{
			adminTemplates.POST("", h.CreateTemplate)
			adminTemplates.PUT("/:id", h.UpdateTemplate)
			adminTemplates.DELETE("/:id", h.DeleteTemplate)
		}
		adminSchedules := admin.Group("/schedules")
		{
			adminSchedules.GET("", h.ListSchedules)
			adminSchedules.GET("/:id", h.GetSchedule)
			adminSchedules.POST("", h.CreateSchedule)
			adminSchedules.PUT("/:id", h.UpdateSchedule)
			adminSchedules.DELETE("/:id", h.DeleteSchedule)
		}
		adminNotificationTargets := admin.Group("/notification-targets")
		{
			adminNotificationTargets.GET("", h.ListNotificationTargets)
			adminNotificationTargets.GET("/:id", h.GetNotificationTarget)
			adminNotificationTargets.POST("", h.CreateNotificationTarget)
			adminNotificationTargets.PUT("/:id", h.UpdateNotificationTarget)
			adminNotificationTargets.DELETE("/:id", h.DeleteNotificationTarget)
		}
		// Queryable audit trail (roadmap M5). Backed by the db audit
		// sink; the memory store serves a bounded ring in dev.
		admin.GET("/audit", h.ListAuditEvents)
		admin.GET("/notification-deliveries", h.ListNotificationDeliveries)
		admin.GET("/notification-deliveries/:id", h.GetNotificationDelivery)
		admin.GET("/integrations/vercel/connections", h.ListVercelConnections)
		admin.POST("/integrations/neon/connections", expensive, h.CreateNeonConnection)
		admin.PUT("/integrations/neon/connections/:id", expensive, h.UpdateNeonConnection)
		admin.DELETE("/integrations/neon/connections/:id", h.DeleteNeonConnection)
		admin.POST("/integrations/neon/connections/:id/sync", expensive, h.SyncNeonConnection)
		admin.GET("/integrations/neon/connections/:id/projects", expensive, h.DiscoverNeonProjects)
		admin.GET("/integrations/neon/connections/:id/projects/:projectId/branches/:branchId/databases", expensive, h.GetNeonDatabases)
		admin.GET("/integrations/neon/connections/:id/projects/:projectId/endpoints", expensive, h.GetNeonEndpoints)
		admin.POST("/integrations/vercel/landing/adoptions", expensive, h.CreateVercelLandingAdoption)
		admin.PUT("/integrations/vercel/landing/adoptions/:id", expensive, h.UpdateVercelLandingAdoption)
		admin.POST("/integrations/vercel/landing/update-reviews", expensive, h.CreateVercelLandingUpdateReview)
		admin.POST("/integrations/vercel/landing/review", expensive, h.ReviewVercelLanding)
		admin.POST("/integrations/vercel/landing/operations/:id/deploy", expensive, h.DeployVercelLanding)
		admin.POST("/integrations/vercel/landing/operations/:id/check", expensive, h.CheckVercelPublication)
		admin.GET("/integrations/vercel/dependencies", h.GetVercelDependencies)
		admin.POST("/integrations/vercel/connections", expensive, h.CreateVercelConnection)
		admin.PUT("/integrations/vercel/connections/:id", expensive, h.UpdateVercelConnection)
		admin.DELETE("/integrations/vercel/connections/:id", h.DeleteVercelConnection)
		admin.GET("/integrations/vercel/connections/:id/projects", expensive, h.ListVercelProjects)
		admin.POST("/integrations/vercel/connections/:id/sync", expensive, h.SyncVercelConnection)
		admin.GET("/source-connections", h.ListSourceConnections)
		admin.POST("/source-connections", h.CreateSourceConnection)
		admin.PUT("/source-connections/:id", h.UpdateSourceConnection)
		admin.POST("/source-connections/:id/token-replacement", h.ReplaceSourceToken)
		admin.GET("/trigger-rules", h.ListTriggerRules)
		admin.POST("/trigger-rules/preview", h.PreviewTriggerRule)
		admin.POST("/trigger-rules", h.SaveTriggerRule)
		admin.POST("/trigger-rules/:id/disable", h.DisableTriggerRule)
		admin.POST("/trigger-rules/:id/check", h.CheckTriggerRef)
		admin.GET("/trigger-deliveries/:id", h.GetTriggerDelivery)
		admin.GET("/trigger-deliveries", h.ListTriggerDeliveries)
		admin.GET("/trigger-deliveries/:id/history", h.GetTriggerDeliveryHistory)
		admin.GET("/webhook-attempts", h.ListWebhookAttempts)
		admin.GET("/trigger-intents", h.ListTriggerIntents)
		admin.GET("/trigger-intents/:id", h.GetTriggerIntent)
		admin.POST("/trigger-intents/:id/approve", h.ApproveTriggerIntent)
		admin.GET("/jobs/:id", h.GetJob)
		admin.POST("/jobs/:id/resolve", h.ResolveJob)
	}

	docker := api.Group("/docker")
	{
		docker.GET("/images", h.ListDockerImages)
		docker.GET("/images/:id", h.GetDockerImage)
		docker.POST("/images/build", writeRole, expensive, h.BuildDockerImage)
		docker.DELETE("/images/:id", adminRole, h.DeleteDockerImage)
		docker.GET("/containers", h.ListContainers)
		docker.POST("/containers", writeRole, h.CreateContainer)
		docker.POST("/containers/:id/stop", writeRole, h.StopContainer)
		docker.DELETE("/containers/:id", adminRole, h.DeleteContainer)
		docker.GET("/containers/:id/logs", h.GetContainerLogs)
		docker.POST("/compose/parse", h.ParseComposeFile)
		docker.PUT("/compose/services/:name", writeRole, h.UpdateComposeService)
		docker.GET("/networks", h.ListDockerNetworks)
		docker.POST("/networks", writeRole, h.CreateDockerNetwork)
		docker.GET("/networks/:id", h.GetDockerNetwork)
		docker.DELETE("/networks/:id", adminRole, h.DeleteDockerNetwork)
		docker.POST("/networks/:id/connect", writeRole, h.ConnectContainerToNetwork)
		docker.GET("/volumes", h.ListDockerVolumes)
		docker.POST("/volumes", writeRole, h.CreateDockerVolume)
		docker.GET("/volumes/:name", h.GetDockerVolume)
		docker.DELETE("/volumes/:name", adminRole, h.DeleteDockerVolume)
	}

	registry := api.Group("/registry")
	{
		registry.GET("/repositories", h.ListRepositories)
		registry.GET("/:name/tags", h.ListTags)
		registry.GET("/:name/manifests/:ref", h.GetManifest)
		registry.POST("/push", writeRole, h.PushImage)
		registry.POST("/pull", writeRole, h.PullImage)
		registry.GET("/:name/referrers/:digest", h.GetReferrers)
	}

	kubernetes := api.Group("/kubernetes")
	{
		// Read-only list/inspect: real client-go reads against the
		// server's configured cluster (Handler methods, h.Kube-backed).
		// Gated at writeRole (operator+): these expose live cluster state
		// — namespaces, workloads, and especially pod logs, which can
		// contain tokens/PII across every namespace the (cluster-wide by
		// chart default) ServiceAccount can see. A plain viewer must not be
		// able to read arbitrary cluster pod logs, so cluster introspection
		// requires the same operator role as the k8s write path below.
		// See SECURITY.md "Kubernetes Access".
		kubernetes.GET("/namespaces", writeRole, h.ListNamespaces)
		kubernetes.GET("/workloads", writeRole, h.ListWorkloads)
		kubernetes.GET("/workloads/:ns/:kind/:name", writeRole, h.GetWorkload)
		kubernetes.GET("/pods/:ns/:name/logs", writeRole, h.GetPodLogs)
		// Write path: still package-level stubs (scale/restart/apply/
		// delete) — separate work, does not use h.Kube.
		kubernetes.POST("/workloads/:ns/:kind/:name/scale", writeRole, h.ScaleWorkload)
		kubernetes.POST("/workloads/:ns/:kind/:name/restart", writeRole, h.RestartWorkload)
		kubernetes.POST("/apply", writeRole, h.ApplyManifest)
		kubernetes.DELETE("/:ns/:kind/:name", adminRole, h.DeleteResource)
	}

	// Read-only cloud inventory & cost panel (OR-2). The GET endpoints
	// are read-level (any authenticated user) — they expose only resource
	// metadata and aggregate cost, never credentials. POST /cloud/refresh
	// busts the server-side TTL cache and triggers a synchronous fan-out
	// to the cloud APIs (one of which, AWS Cost Explorer, is billed per
	// request), so it carries the writeRole gate AND the per-user rate
	// limiter like the other expensive POST actions.
	cloud := api.Group("/cloud")
	{
		cloud.GET("/inventory", h.GetCloudInventory)
		cloud.GET("/costs", h.GetCloudCosts)
		cloud.POST("/refresh", writeRole, expensive, h.RefreshCloud)
	}

	environments := api.Group("/environments")
	{
		environments.GET("", h.ListEnvironments)
		environments.GET("/:id/secret-keys", h.ListEnvironmentSecretKeys)
		environments.POST("", writeRole, h.CreateEnvironment)
		environments.PUT("/:id", writeRole, h.UpdateEnvironment)
		environments.DELETE("/:id", adminRole, mfa, h.DeleteEnvironment)
		environments.GET("/:id/secrets/:key",
			adminRole, mfa,
			auth.RequirePermission(auth.ResourceSecret, auth.ActionReveal),
			h.RevealSecret)
		environments.PUT("/:id/secrets/:key", adminRole, mfa, h.PutSecret)
		environments.DELETE("/:id/secrets/:key", adminRole, mfa, h.DeleteSecret)
		environments.POST("/:id/secrets/promote", adminRole, mfa, h.PromoteSecrets)
	}

	api.POST("/pipelines/:id/runs/:runId/promote", writeRole, h.PromoteRun)
	api.POST("/pipelines/:id/runs/:runId/approve", h.ApprovePromotion)
	api.GET("/pipelines/:id/runs/:runId/env-status", h.GetEnvStatus)

	// Stage-level approval gates (StageTypeApproval, HS26-05-03). RBAC is
	// an inline admin-or-approver check in the approve/reject handlers,
	// matching the promotion /approve route above (no route-level role
	// middleware). The list endpoint is read-only for any authenticated
	// user (the run page polls it to surface awaiting gates).
	api.GET("/pipelines/:id/runs/:runId/stage-approvals", h.ListStageApprovals)
	api.POST("/pipelines/:id/runs/:runId/stages/:stageId/approve", h.ApproveStage)
	api.POST("/pipelines/:id/runs/:runId/stages/:stageId/reject", h.RejectStage)

	// Governance admission hook (Phase-4). The middleware is a no-op when
	// COOKER_GOVERNANCE_URL is empty, so this is safe to wire unconditionally.
	// Pipeline-defined deploy stages are caught by the executor pre-stage hook
	// (Milestone C — service.WithDeployGovernanceHook wired in server.go).
	// The middleware here gates the synchronous /apps/:id/deploy entrypoint.
	govDeploy := auth.RequireGovernanceAllow(
		s.governance,
		governance.AppDeployExtractor(s.store),
		auth.BreakGlassOption{Enabled: s.config.Governance.BreakGlassEnabled},
	)

	apps := api.Group("/apps")
	{
		apps.GET("/source-connections", h.AppSourceConnections)
		apps.GET("", h.ListApps)
		apps.POST("", writeRole, h.CreateApp)
		// Pre-import build detection for the New-App wizard. Static
		// segment beside /:id siblings; network-bound (shallow clone)
		// → rate-limited like deploy.
		apps.POST("/detect-build", writeRole, expensive, h.DetectAppBuild)
		apps.POST("/inspect", writeRole, expensive, h.InspectAppRepository)
		apps.GET("/deployment-capabilities", writeRole, h.AppDeploymentCapabilities)
		apps.GET("/github/connection", writeRole, expensive, h.GitHubConnection)
		apps.GET("/github/repositories", writeRole, expensive, h.GitHubRepositories)
		apps.GET("/github/revisions", writeRole, expensive, h.GitHubRevisions)
		apps.GET("/:id", h.GetApp)
		apps.PUT("/:id", writeRole, h.UpdateApp)
		apps.DELETE("/:id", adminRole, mfa, h.DeleteApp)
		apps.POST("/:id/deploy", writeRole, expensive, idempotencyMiddleware(s.idempotency), govDeploy, h.DeployApp)
		// Deploy history + one-click rollback + drift (roadmap M3). A
		// rollback IS a deploy: same rate limit, idempotency and
		// governance gates. Drift is writeRole because it reveals live
		// cluster state (same rationale as the kubernetes read path).
		apps.GET("/:id/deploys", h.ListAppDeploys)
		apps.POST("/:id/rollback", writeRole, expensive, idempotencyMiddleware(s.idempotency), govDeploy, h.RollbackApp)
		apps.GET("/:id/drift", writeRole, h.GetAppDrift)
		// Canary deployments (OR-1). Status is read-level (the detail-page
		// panel polls it). Promote shifts ALL traffic to the new version —
		// a production change the governance policy must be able to veto,
		// so it carries the govDeploy admission gate like deploy/rollback
		// (PM26-07-11). Abort is the SAFE direction (roll traffic back to
		// the current stable) and must stay available even when governance
		// is unreachable (fail-closed 503) — gating the rollback path would
		// block the exact recovery action an operator needs mid-incident —
		// so it carries writeRole only. Both are fast control-plane ops
		// (re-balance an existing split), not new builds, so they skip the
		// expensive rate limiter and idempotency middleware.
		apps.GET("/:id/canary", h.GetAppCanary)
		apps.POST("/:id/canary/promote", writeRole, govDeploy, h.PromoteAppCanary)
		apps.POST("/:id/canary/abort", writeRole, h.AbortAppCanary)
		apps.PUT("/:id/webhook",
			adminRole, mfa,
			auth.RequirePermission(auth.ResourceWebhook, auth.ActionUpdate),
			h.SetAppWebhookSecret)
		// Deployment-view runtime panel: live container/pod state for one
		// service of the app's compose deployment DAG.
		apps.GET("/:id/services/:svc/runtime", h.GetServiceRuntime)
		// Runtime log snapshots share the live stream's operator/admin boundary.
		apps.GET("/:id/services/:svc/log-replicas", writeRole, h.GetServiceLogReplicas)
		apps.POST("/:id/services/:svc/log-sessions", writeRole, h.OpenServiceLogSession)
		apps.GET("/:id/services/:svc/log-sessions/:sessionId", writeRole, h.GetServiceLogSession)
		apps.GET("/:id/services/:svc/log-sessions/:sessionId/download", writeRole, h.DownloadServiceLogSession)
		apps.DELETE("/:id/services/:svc/log-sessions/:sessionId", writeRole, h.CloseServiceLogSession)
	}

	hosts := api.Group("/hosts")
	{
		hosts.GET("", h.ListHosts)
		hosts.POST("", writeRole, h.CreateHost)
		hosts.GET("/:id", h.GetHost)
		hosts.PUT("/:id", writeRole, h.UpdateHost)
		hosts.DELETE("/:id", adminRole, mfa, h.DeleteHost)
	}

	// Git provider webhook receivers (unauthenticated — each provider's
	// signature / token header is the authentication). These routes are NOT
	// under the /api/v1 per-user limiter, and each request costs a DB lookup
	// + a secret decryption BEFORE the signature check — so a dedicated
	// per-source-IP limiter runs first to bound unauthenticated amplification
	// (C-webhook-logs). It sits ahead of idempotency so a throttled request
	// never touches the store or the crypto codec.
	var webhookLimit gin.HandlerFunc = func(c *gin.Context) { c.Next() }
	if s.config.RateLimit.Webhook.Enabled {
		wl := newRateLimiter(s.config.RateLimit.Webhook.PerMinute, s.config.RateLimit.Webhook.Burst)
		s.webhookRateLimiter = wl
		webhookLimit = wl.webhookMiddleware()
	}
	s.router.POST("/webhooks/connections/:id", webhookLimit, h.SourceWebhook)
	s.router.POST("/webhooks/github", webhookLimit, idempotencyMiddleware(s.idempotency), h.GitHubWebhook)
	s.router.POST("/webhooks/gitlab", webhookLimit, idempotencyMiddleware(s.idempotency), h.GitLabWebhook)
	s.router.POST("/webhooks/bitbucket", webhookLimit, idempotencyMiddleware(s.idempotency), h.BitbucketWebhook)
	s.router.POST("/webhooks/gitea", webhookLimit, idempotencyMiddleware(s.idempotency), h.GiteaWebhook)

	if s.localAuth != nil {
		api.GET("/auth/local/me", s.localAuth.Me)
	}

	// Personal-access / service-account tokens (product-plan Tier 1).
	// RBAC is enforced inside the service, not at the route, because the
	// rules are relational, not role-flat: create caps the new token's
	// role at the caller's own role; list/delete are scoped to ownership
	// (admins see/manage all). No route-level MFA gate — own-token
	// management must work without step-up; an admin deleting ANOTHER
	// user's token is MFA-gated inline in the handler (matching the
	// destructive-admin-route convention). A request authenticated by a
	// token is refused create/delete in the service (no self-replication).
	tokens := api.Group("/tokens")
	{
		tokens.POST("", h.CreateAPIToken)
		tokens.GET("", h.ListAPITokens)
		tokens.DELETE("/:id", h.DeleteAPIToken)
	}

	// Self-hosted licensing (M2 — docs/launch/01-billing-monetization.md
	// §4). GET is readable by any authenticated user (the UI shows/hides
	// paid features from the status + entitlements); install/remove are
	// admin-only operator actions. No entitlement gate is applied to any
	// EXISTING route (open-core split is a pending product decision — see
	// server.entitlementGate).
	license := api.Group("/license")
	{
		license.GET("", h.GetLicense)
		license.POST("", adminRole, h.InstallLicense)
		license.DELETE("", adminRole, h.DeleteLicense)
	}

	settings := api.Group("/settings")
	{
		settings.GET("/registries", h.ListRegistryConfigs)
		settings.POST("/registries", adminRole, mfa, h.AddRegistryConfig)
		settings.PATCH("/registries/:id/grants", adminRole, mfa, h.UpdateRegistryGrants)
		settings.DELETE("/registries/:id", adminRole, mfa, h.DeleteRegistryConfig)
		settings.GET("/clusters", h.ListClusterConfigs)
		settings.POST("/clusters", adminRole, h.AddClusterConfig)
		settings.DELETE("/clusters/:id", adminRole, h.DeleteClusterConfig)
		// Secrets-backend connectivity probe (roadmap M5 / F12). The
		// settings group carries no MFA gate, so this admin action
		// adds it explicitly, matching the /admin group's posture.
		settings.POST("/secrets/test", adminRole, mfa, h.TestSecretsBackend)
	}

	// In-app feedback → GitHub issue relay. Any authenticated user
	// (viewers included) may submit — no writeRole gate — but the
	// outbound GitHub call carries the per-user rate limiter like the
	// other expensive POST actions.
	api.POST("/feedback", expensive, h.SubmitFeedback)

	api.POST("/ws-tickets", s.issueWSTicket)

	ws := s.router.Group("/ws", nativeRuntimeLogHeaders(), s.wsTicketGate())
	{
		ws.GET("/pipeline-run/:runId", func(c *gin.Context) {
			s.wsHub.HandlePipelineRun(c.Writer, c.Request, c.Param("runId"))
		})
		ws.GET("/app-run/:runId", func(c *gin.Context) {
			s.wsHub.handleConnection(c.Writer, c.Request, "app-run:"+c.Param("runId"))
		})
		ws.GET("/docker/build/:buildId", func(c *gin.Context) {
			s.wsHub.HandleDockerBuild(c.Writer, c.Request, c.Param("buildId"))
		})
		ws.GET("/runs/:runId/stages/:stageId/logs", func(c *gin.Context) {
			s.wsHub.HandleStageLogs(c.Writer, c.Request, c.Param("runId"), c.Param("stageId"))
		})
		// Live container/pod logs for a deployed service (runtime panel).
		ws.GET("/runtime/:appId/:serviceId/logs", func(c *gin.Context) {
			appID, svc := c.Param("appId"), c.Param("serviceId")
			produce, ok := h.RuntimeLogsProducer(appID, svc)
			if !ok {
				c.JSON(http.StatusServiceUnavailable, gin.H{"error": "runtime logs not available"})
				return
			}
			s.wsHub.HandleRuntimeLogs(c.Writer, c.Request, appID, svc, produce)
		})
		ws.GET("/pipelines/:pipelineId/runs/:runId/stages/:stageId/runtime-logs", func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			c.Header("X-Content-Type-Options", "nosniff")
			if s.wsHub == nil || h.Runtime == nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"error": service.ErrRuntimeLogUnavailable.Error()})
				return
			}
			subject, ok := nativeRuntimeLogSubject(c.Request.URL.Path)
			if !ok {
				c.JSON(http.StatusBadRequest, gin.H{"error": service.ErrRuntimeLogRequest.Error()})
				return
			}
			channel, produce, err := h.PrepareNativeStageLogs(c.Request.Context(), subject)
			if err != nil {
				status, message := nativeRuntimeLogError(err)
				c.JSON(status, gin.H{"error": message})
				return
			}
			s.wsHub.handleNativeRuntimeLogs(c.Writer, c.Request, channel, produce)
		})
		ws.GET("/kubernetes/watch", func(c *gin.Context) {
			s.wsHub.HandleKubeWatch(c.Writer, c.Request, c.Query("namespace"), c.Query("resource"))
		})
	}

	// Static-asset root is configurable (COOKER_STATIC_DIR) so the binary
	// can serve the SPA from a non-default path when run outside the
	// official image. Defaults to /usr/share/cooker/static.
	staticDir := "/usr/share/cooker/static"
	if s.config != nil && s.config.StaticDir != "" {
		staticDir = s.config.StaticDir
	}
	s.router.NoRoute(spaIndexHandler(filepath.Join(staticDir, "index.html")))
	s.router.GET("/.well-known/security.txt", securityTxtHandler())
	s.router.GET("/assets/*filepath", assetsHandler(filepath.Join(staticDir, "assets")))
	s.router.HEAD("/assets/*filepath", assetsHandler(filepath.Join(staticDir, "assets")))
}
