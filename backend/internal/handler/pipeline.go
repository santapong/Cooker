package handler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/santapong/cooker/internal/auth"
	"github.com/santapong/cooker/internal/jobqueue"
	"github.com/santapong/cooker/internal/model"
	"github.com/santapong/cooker/internal/service"
	"github.com/santapong/cooker/internal/store"
	"github.com/santapong/cooker/internal/validate"
)

// bearerFromAuthHeader returns the raw bearer token (no "Bearer " prefix).
// Empty string + false when the header is absent or malformed. Used by
// RunPipeline to compute a forensic hash; the token itself is not retained.
func bearerFromAuthHeader(h string) (string, bool) {
	const prefix = "Bearer "
	if !strings.HasPrefix(h, prefix) {
		return "", false
	}
	tok := strings.TrimSpace(strings.TrimPrefix(h, prefix))
	return tok, tok != ""
}

// validatePipelineInput rejects malformed pipeline payloads. Called
// from CreatePipeline and UpdatePipeline before any store write.
func validatePipelineInput(p *model.Pipeline) error {
	if err := validate.Name("name", p.Name); err != nil {
		return err
	}
	if err := validate.Description("description", p.Description); err != nil {
		return err
	}
	if err := validate.RunDeadline(p.RunDeadline); err != nil {
		return err
	}
	if err := service.ValidatePipelineSource(p); err != nil {
		return err
	}
	for i, s := range p.Stages {
		if err := validate.StageType(s.Type); err != nil {
			return err
		}
		if err := validate.RetryPolicy(s.Config.Retry); err != nil {
			return fmt.Errorf("stage %d: %w", i, err)
		}
		if err := validate.CacheSpec(s.Config.Cache); err != nil {
			return fmt.Errorf("stage %d: %w", i, err)
		}
	}
	return nil
}

// ListPipelines returns all pipelines visible to the caller.
//
// @Summary      List pipelines
// @Tags         pipelines
// @Produce      json
// @Success      200  {array}   model.Pipeline
// @Failure      401  {object}  map[string]string
// @Security     BearerAuth
// @Router       /pipelines [get]
func (h *Handler) ListPipelines(c *gin.Context) {
	limit := intQuery(c, "limit", listDefaultLimit, 1, listMaxLimit)
	offset := intQuery(c, "offset", 0, 0, 1<<30)
	pipelines, err := h.Store.Pipelines.List(c.Request.Context(), limit, offset)
	if abortStoreErr(c, err, "pipelines not found") {
		return
	}
	if pipelines == nil {
		pipelines = []*model.Pipeline{}
	}
	c.JSON(http.StatusOK, pipelines)
}

func (h *Handler) CreatePipeline(c *gin.Context) {
	var p model.Pipeline
	if err := c.ShouldBindJSON(&p); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	h.createPipeline(c, &p)
}

// createPipeline runs the shared create path: per-field validation,
// DAG validation, server-field assignment (fresh ID + timestamps),
// nil-slice normalisation, and the store write. CreatePipeline (JSON
// body) and ImportPipeline (YAML body) both funnel through here so an
// imported pipeline is validated and persisted byte-for-byte the same
// way the editor's create is — one source of truth for the error
// envelope and the server-assigned fields. The caller is responsible
// for having populated p's authored fields; this overwrites any
// client-supplied ID/timestamps/version.
func (h *Handler) createPipeline(c *gin.Context, p *model.Pipeline) {
	if h.saveNewPipeline(c, p) {
		c.JSON(http.StatusCreated, p)
	}
}

// saveNewPipeline also serves preset creation, which returns a template ID
// alongside the newly created pipeline.
func (h *Handler) saveNewPipeline(c *gin.Context, p *model.Pipeline) bool {
	if err := validatePipelineInput(p); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return false
	}
	if err := service.ValidatePipelineRuntimeEnvironments(c.Request.Context(), h.Store.Environments, p); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return false
	}

	if dagErrs := service.ValidatePipelineDAG(p); len(dagErrs) > 0 {
		c.JSON(http.StatusBadRequest, gin.H{"valid": false, "errors": dagErrs})
		return false
	}

	p.ID = uuid.New().String()
	now := time.Now()
	p.CreatedAt = now
	p.UpdatedAt = now
	// Server owns the optimistic-concurrency token; a YAML/JSON body
	// must not be able to seed it.
	// PostgreSQL's initial version is one; return the same token that both
	// stores persist so a newly created definition can be conditionally edited.
	p.Version = 1

	p.SetDefaults()

	if err := h.Store.Pipelines.Create(c.Request.Context(), p); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return false
	}
	return true
}

func (h *Handler) GetPipeline(c *gin.Context) {
	p, err := h.Store.Pipelines.Get(c.Request.Context(), c.Param("id"))
	if abortStoreErr(c, err, "pipeline not found") {
		return
	}
	c.JSON(http.StatusOK, p)
}

// maxImportYAMLBytes caps the import body. A pipeline document is a
// handful of KB even with many stages; 1 MiB is generous headroom while
// stopping a single request from buffering an unbounded body into
// memory before the YAML parser sees it.
const maxImportYAMLBytes = 1 << 20

// pipelineFilenameRe strips a pipeline name down to a filesystem-safe
// slug for the suggested download filename. Anything outside the class
// collapses to a single hyphen.
var pipelineFilenameRe = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

// pipelineYAMLFilename derives "<slug>.cooker.yaml" from a pipeline
// name, falling back to "pipeline" when the slug is empty. The
// .cooker.yaml suffix signals the document is a Cooker pipeline-as-code
// file without claiming the bare .yaml association.
func pipelineYAMLFilename(name string) string {
	slug := strings.Trim(pipelineFilenameRe.ReplaceAllString(name, "-"), "-.")
	if slug == "" {
		slug = "pipeline"
	}
	const maxSlug = 80
	if len(slug) > maxSlug {
		slug = strings.Trim(slug[:maxSlug], "-.")
	}
	return slug + ".cooker.yaml"
}

// ExportPipeline renders a pipeline as a pipeline-as-code YAML document
// (product-plan Tier 2). Read-level RBAC: same gate as GET /pipelines/:id.
// Server-assigned fields (id, timestamps, version) are stripped by the
// service so the document is portable and version-controllable.
//
// @Summary      Export a pipeline as YAML
// @Tags         pipelines
// @Produce      application/yaml
// @Param        id   path      string  true  "Pipeline ID"
// @Success      200  {string}  string  "Pipeline-as-code YAML document"
// @Failure      404  {object}  map[string]string
// @Security     BearerAuth
// @Router       /pipelines/{id}/export [get]
func (h *Handler) ExportPipeline(c *gin.Context) {
	p, err := h.Store.Pipelines.Get(c.Request.Context(), c.Param("id"))
	if abortStoreErr(c, err, "pipeline not found") {
		return
	}
	out, err := service.ExportPipelineYAML(p)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%q", pipelineYAMLFilename(p.Name)))
	c.Data(http.StatusOK, "application/yaml; charset=utf-8", out)
}

// ImportPipeline creates a NEW pipeline from a pipeline-as-code YAML
// document (product-plan Tier 2). Same write gate as CreatePipeline.
//
// The body is the raw YAML document (Content-Type application/yaml or
// text/yaml). The envelope's apiVersion/kind are checked first; an
// unknown value, malformed YAML, or an empty body all 400. The parsed
// pipeline then runs the EXACT create path (validatePipelineInput +
// ValidatePipelineDAG + fresh ID/timestamps) so an invalid import fails
// with the same error envelope the editor sees, and a fresh ID is
// always minted — importing the same file twice yields two pipelines
// (no name-collision handling; create has none and the model has no
// unique-name constraint).
//
// @Summary      Import a pipeline from YAML
// @Tags         pipelines
// @Accept       application/yaml
// @Produce      json
// @Success      201  {object}  model.Pipeline
// @Failure      400  {object}  map[string]string
// @Failure      403  {object}  map[string]string
// @Security     BearerAuth
// @Router       /pipelines/import [post]
func (h *Handler) ImportPipeline(c *gin.Context) {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxImportYAMLBytes+1))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "could not read request body"})
		return
	}
	if len(body) > maxImportYAMLBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "pipeline document too large"})
		return
	}

	p, err := service.ImportPipelineYAML(body)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	h.createPipeline(c, p)
}

func (h *Handler) UpdatePipeline(c *gin.Context) {
	id := c.Param("id")
	existing, err := h.Store.Pipelines.Get(c.Request.Context(), id)
	if abortStoreErr(c, err, "pipeline not found") {
		return
	}

	var input struct {
		model.Pipeline
		Version json.RawMessage `json:"version"`
	}
	if err := c.ShouldBindJSON(&input); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	p := input.Pipeline
	// An explicit version, including zero, is the editor's precondition.
	// Omitted versions retain the legacy update contract; malformed/null
	// versions must not silently downgrade a conditional edit to that path.
	if len(input.Version) != 0 {
		var submitted int
		if strings.TrimSpace(string(input.Version)) == "null" || json.Unmarshal(input.Version, &submitted) != nil || submitted < 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid pipeline version"})
			return
		}
		if submitted != existing.Version {
			abortStoreErr(c, store.ErrConflict, "pipeline not found")
			return
		}
	}
	if err := validatePipelineInput(&p); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if err := service.ValidatePipelineRuntimeEnvironments(c.Request.Context(), h.Store.Environments, &p); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	p.ID = id
	p.CreatedAt = existing.CreatedAt
	p.UpdatedAt = time.Now()
	// Preserve the database CAS after the submitted-version check: another
	// writer can still win between this read and Update. ErrConflict is 409.
	p.Version = existing.Version

	if err := h.Store.Pipelines.Update(c.Request.Context(), &p); err != nil {
		if abortStoreErr(c, err, "pipeline not found") {
			return
		}
	}
	c.JSON(http.StatusOK, p)
}

func (h *Handler) DeletePipeline(c *gin.Context) {
	if err := h.Store.Pipelines.Delete(c.Request.Context(), c.Param("id")); err != nil {
		if abortStoreErr(c, err, "pipeline not found") {
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"message": "deleted"})
}

func (h *Handler) ValidatePipeline(c *gin.Context) {
	p, err := h.Store.Pipelines.Get(c.Request.Context(), c.Param("id"))
	if abortStoreErr(c, err, "pipeline not found") {
		return
	}
	dagErrs := service.ValidatePipelineDAG(p)
	if len(dagErrs) > 0 {
		c.JSON(http.StatusBadRequest, gin.H{"valid": false, "errors": dagErrs})
		return
	}
	c.JSON(http.StatusOK, gin.H{"valid": true, "errors": []string{}})
}

// RunPipeline kicks off a new run for the pipeline. Rate-limited.
//
// When COOKER_JOBQUEUE_ENABLED=true and the server wired an Enqueuer,
// this returns 202 immediately after persisting the pending run and
// enqueueing a job; a worker (service.JobQueueRunner) picks it up.
// Otherwise the existing inline Runs.Spawn path runs unchanged.
//
// @Summary      Run a pipeline
// @Tags         pipelines
// @Param        id    path      string  true  "Pipeline ID"
// @Produce      json
// @Success      202   {object}  model.PipelineRun
// @Failure      400   {object}  map[string]string
// @Failure      403   {object}  map[string]string
// @Failure      429   {object}  map[string]string  "Rate limit exceeded"
// @Security     BearerAuth
// @Router       /pipelines/{id}/run [post]
func (h *Handler) RunPipeline(c *gin.Context) {
	p, err := h.Store.Pipelines.Get(c.Request.Context(), c.Param("id"))
	if abortStoreErr(c, err, "pipeline not found") {
		return
	}
	if p.Source != nil && h.Enqueuer == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "source-bound pipelines require durable admission"})
		return
	}

	run := &model.PipelineRun{
		ID:         uuid.New().String(),
		PipelineID: p.ID,
		Status:     model.RunStatusPending,
		StageRuns:  make([]model.StageRun, 0, len(p.Stages)),
		Variables:  p.Variables,
		// Definition stamp for run-diff: which pipeline version this
		// run executed. 0 only on rows predating migration 017.
		PipelineVersion: p.Version,
	}

	// Capture the actor that started the run so the deploy-stage executor
	// can consult the governance gate on their behalf later, when their
	// bearer is no longer in hand. Token hash is for audit forensics; the
	// raw token is never persisted. Dev mode (no OIDC) yields an empty
	// Subject which leaves the columns blank — the executor treats that as
	// "skip governance" (pre-Phase-4 path).
	if u := auth.GetUser(c); u != nil {
		run.StartedByUserSub = u.Subject
		run.StartedByEmail = u.Email
		run.StartedByGroups = append([]string(nil), u.Groups...)
	}
	if raw, ok := bearerFromAuthHeader(c.GetHeader("Authorization")); ok {
		sum := sha256.Sum256([]byte(raw))
		run.StartedByTokenHash = hex.EncodeToString(sum[:16])
	}

	for _, stage := range p.Stages {
		run.StageRuns = append(run.StageRuns, model.StageRun{
			StageID: stage.ID,
			Status:  model.RunStatusPending,
		})
	}

	// Accept durable work before creating its queryable run view. The queue
	// holds the complete immutable definition and actor, allowing a worker or
	// recovery to recreate the view if this process stops between the writes.
	if h.Enqueuer != nil {
		planned, ok := h.Enqueuer.(interface {
			EnqueuePlannedRun(context.Context, *model.Pipeline, *model.PipelineRun) error
		})
		if !ok {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "durable pipeline admission is unavailable"})
			return
		}
		run.CreatedAt = time.Now().UTC()
		if err := planned.EnqueuePlannedRun(c.Request.Context(), p, run); err != nil {
			slog.Warn("RunPipeline: enqueue failed", "run", run.ID, "err", err)
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "deployment could not be queued", "runId": run.ID})
			return
		}
		viewCtx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 5*time.Second)
		defer cancel()
		if snapshots, ok := h.Enqueuer.(interface {
			AcceptedRunSnapshot(context.Context, string) (*model.PipelineRun, error)
		}); ok {
			accepted, snapshotErr := snapshots.AcceptedRunSnapshot(viewCtx, run.ID)
			if snapshotErr == nil && accepted != nil && accepted.ID == run.ID && accepted.PipelineID == p.ID && accepted.PipelineVersion == p.Version && accepted.StartedByUserSub == run.StartedByUserSub && accepted.StartedByTokenHash == run.StartedByTokenHash {
				run = accepted.Clone()
			} else {
				// Acceptance is already durable; an unavailable query projection
				// must not turn the result into an enqueue failure or select a new ref.
				slog.Warn("RunPipeline: accepted source view awaits recovery", "run", run.ID)
			}
		}
		if err := h.Store.Runs.Create(viewCtx, run); err != nil && !errors.Is(err, store.ErrConflict) {
			// Acceptance already committed. Reporting failure here could cause
			// the caller to submit duplicate work; the worker repairs this view.
			slog.Warn("RunPipeline: accepted run view awaits recovery", "run", run.ID, "err", err)
		}
		c.JSON(http.StatusAccepted, run)
		return
	}
	if err := h.Store.Runs.Create(c.Request.Context(), run); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	// Inline path (pre-Phase-1 behaviour, still the default). Spawn the
	// executor in a tracked goroutine. The handler returns 202
	// immediately with the pending run; the caller polls / streams
	// status. Without an Executor or RunSpawner the run stays pending
	// (matches the old behaviour for tests that don't wire either).
	//
	// F2 (docs/audits/2026-05-handler-layering.md Finding 2): the
	// terminal-status state machine lives inside Executor.Execute now;
	// the handler's job is to persist the run as Execute returned it.
	// Do NOT re-derive run.Status from runCopy.Status here — Execute
	// guarantees a terminal value and Cancelled stays Cancelled.
	if h.Runs != nil && h.Executor != nil {
		// Snapshot the run BEFORE spawning. Once SpawnWithDeadline starts
		// the executor goroutine it mutates `run` (and its StageRuns) in
		// place, so encoding `run` directly in the 202 response would race
		// the executor (F15, docs/proposals/run-state-concurrency-2026.md).
		// Taken here on this goroutine, the snapshot is sequenced-before
		// the spawn.
		snapshot := run.Clone()
		// Per-pipeline RunDeadline override; 0 falls back to the
		// cluster default inside the coordinator.
		spawnErr := h.Runs.SpawnWithDeadline(context.Background(), run.ID, service.PipelineRunDeadline(p), func(ctx context.Context) error {
			_, execErr := h.Executor.Execute(ctx, p, run)
			if err := h.Store.Runs.Update(ctx, run); err != nil {
				return err
			}
			// Emit the terminal-run event. The inline path owns this;
			// the queue path emits after durable completion instead. A run
			// takes exactly one path, so this never double-sends.
			service.NotifyRunOutcome(h.Dispatcher, p, run, execErr)
			return execErr
		})
		if spawnErr != nil {
			abortRunCapacity(c, spawnErr)
			return
		}
		c.JSON(http.StatusAccepted, snapshot)
		return
	}
	// No executor/spawner wired: the run stays pending and is not mutated,
	// so encoding it directly is safe.
	c.JSON(http.StatusAccepted, run)
}

// Run-history pagination bounds. The default keeps the common "recent
// activity" view to one page; the max stops a single request from
// dragging the whole history (runs carry three JSONB blobs each).
const (
	listRunsDefaultLimit = 50
	listRunsMaxLimit     = 200
	// listDefaultLimit / listMaxLimit page the entity list endpoints
	// (pipelines, apps, hosts, environments) via ?limit=&offset=.
	// Existing clients that never paged keep working: 100 covers any
	// realistic single-screen listing, and pages are stable per the
	// store ORDER BY contract.
	listDefaultLimit = 100
	listMaxLimit     = 1000
)

// intQuery parses an integer query param, falling back to def when the
// param is absent or malformed (cosmetic params don't 400, matching
// the tailLines convention) and clamping the result to [min, max].
func intQuery(c *gin.Context, name string, def, min, max int) int {
	out := def
	if v := c.Query(name); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			out = n
		}
	}
	if out < min {
		out = min
	}
	if out > max {
		out = max
	}
	return out
}

func (h *Handler) ListPipelineRuns(c *gin.Context) {
	limit := intQuery(c, "limit", listRunsDefaultLimit, 1, listRunsMaxLimit)
	offset := intQuery(c, "offset", 0, 0, 1<<30)
	runs, err := h.Store.Runs.List(c.Request.Context(), c.Param("id"), limit, offset)
	if abortStoreErr(c, err, "runs not found") {
		return
	}
	if runs == nil {
		runs = []*model.PipelineRun{}
	}
	c.JSON(http.StatusOK, runs)
}

func (h *Handler) GetPipelineRun(c *gin.Context) {
	run, ok := h.loadRunSummaryForPipeline(c, c.Param("runId"), c.Param("id"))
	if !ok {
		return
	}
	c.JSON(http.StatusOK, run)
}

func (h *Handler) CancelPipelineRun(c *gin.Context) {
	run, ok := h.loadRunForPipeline(c, c.Param("runId"), c.Param("id"))
	if !ok {
		return
	}
	if leases, ok := h.Jobs.(jobqueue.LeaseStore); ok {
		atomic, supportsAtomic := h.Jobs.(interface{ AtomicLifecycle() bool })
		if !supportsAtomic || !atomic.AtomicLifecycle() {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "atomic cancellation is unavailable"})
			return
		}

		for _, id := range []string{"run:" + run.ID, "app-run:" + run.ID} {
			job, err := h.Jobs.Get(c.Request.Context(), id)
			if errors.Is(err, jobqueue.ErrNotFound) {
				continue
			}
			if err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"error": "cannot verify queued execution"})
				return
			}
			status, err := leases.Cancel(c.Request.Context(), job.ID)
			if err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"error": "cannot request cancellation"})
				return
			}
			if status == jobqueue.StatusSucceeded || status == jobqueue.StatusFailed {
				c.JSON(http.StatusConflict, gin.H{"error": "deployment already finished"})
				return
			}
			runStatus, message := model.RunStatusNeedsAttention, "cancellation requested; inspect external work before resolving the deployment"
			if status == jobqueue.StatusCancelled {
				runStatus, message = model.RunStatusCancelled, "cancelled before execution"
			}
			c.JSON(http.StatusAccepted, gin.H{"message": message, "runId": run.ID, "jobId": job.ID, "status": runStatus})
			return
		}
	}
	// Status-only write: UpdateStatus touches just status/finished_at/error,
	// so it neither re-marshals the run's JSONB blobs (F18) nor overwrites
	// stage_runs / heartbeat_at with this handler's stale loaded copy.
	if err := h.Store.Runs.UpdateStatus(c.Request.Context(), run.ID, model.RunStatusCancelled, run.FinishedAt, run.Error); err != nil {
		if abortStoreErr(c, err, "run not found") {
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"message": "cancelled", "runId": run.ID})
}

// GetStageLogs returns the on-disk log capture for a single stage of a
// pipeline run. The frontend uses this for backfill on first paint;
// live tail comes from the per-stage WebSocket channel exposed by
// /ws/runs/:runId/stages/:stageId/logs (see internal/server/router.go).
func (h *Handler) GetStageLogs(c *gin.Context) {
	run, ok := h.loadRunForPipeline(c, c.Param("runId"), c.Param("id"))
	if !ok {
		return
	}
	stageID := c.Param("stageId")
	for i := range run.StageRuns {
		if run.StageRuns[i].StageID == stageID {
			c.JSON(http.StatusOK, gin.H{"logs": run.StageRuns[i].Logs})
			return
		}
	}
	c.JSON(http.StatusNotFound, gin.H{"error": "stage not found"})
}

// GetRunDiff compares a run against a baseline run of the same
// pipeline (roadmap M3). ?against=<runId> picks an explicit baseline;
// the default "last-success" resolves to the most recent successful
// run created before this one.
func (h *Handler) GetRunDiff(c *gin.Context) {
	pipelineID := c.Param("id")
	base, ok := h.loadRunForPipeline(c, c.Param("runId"), pipelineID)
	if !ok {
		return
	}
	// Stage names are cosmetic on the diff; a missing pipeline row
	// (e.g. deleted since the run) must not 404 the comparison.
	p, _ := h.Store.Pipelines.Get(c.Request.Context(), pipelineID)

	againstParam := c.Query("against")
	var against *model.PipelineRun
	switch {
	case againstParam == "" || againstParam == "last-success":
		// Bounded at 200: looking further back than this to find a
		// successful baseline is a reasonable cap; if no success exists
		// in the last 200 runs we report "no successful prior run" below.
		// The list path strips logs in the store, so rows are cheap.
		const runDiffSearchLimit = 200
		runs, err := h.Store.Runs.List(c.Request.Context(), pipelineID, runDiffSearchLimit, 0)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		for _, r := range runs {
			if r.ID != base.ID && r.Status == model.RunStatusSuccess && r.CreatedAt.Before(base.CreatedAt) {
				against = r
				break
			}
		}
		if against == nil {
			c.JSON(http.StatusOK, service.RunDiff{Reason: "no successful prior run", Stages: []service.StageDiff{}})
			return
		}
	default:
		var okAgainst bool
		against, okAgainst = h.loadRunForPipeline(c, againstParam, pipelineID)
		if !okAgainst {
			return
		}
	}
	c.JSON(http.StatusOK, service.BuildRunDiff(base, against, p))
}

// GetPipelineAnalytics computes stage-duration and success-rate
// statistics from recent run history (roadmap M4). ?runs=N bounds the
// sample (default 30, max 200).
func (h *Handler) GetPipelineAnalytics(c *gin.Context) {
	pipelineID := c.Param("id")
	p, err := h.Store.Pipelines.Get(c.Request.Context(), pipelineID)
	if abortStoreErr(c, err, "pipeline not found") {
		return
	}
	n := 30
	if v := c.Query("runs"); v != "" {
		if parsed, perr := strconv.Atoi(v); perr == nil && parsed > 0 {
			n = parsed
		}
	}
	if n > 200 {
		n = 200
	}
	// List is newest-first and bounds the window in SQL (logs are
	// stripped on the list path — analytics only reads timestamps,
	// statuses and outputs).
	runs, err := h.Store.Runs.List(c.Request.Context(), pipelineID, n, 0)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, service.ComputeAnalytics(p, runs))
}
