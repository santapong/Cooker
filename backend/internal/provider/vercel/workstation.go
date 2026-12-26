package vercel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"
)

// A single operator-managed connection uses the local Vercel CLI login.
// The configured IDs are never supplied by the browser. There is no token
// in the connection, so the publishing and provider-management paths cannot
// use the workstation login. Refresh is manual, through the admin sync route.
const workstationID = "workstation-cli"

// The loopback CLI reads an explicit list on demand. Token connections
// keep their own limit because they also run periodic background syncs.
const maxWorkstationProjects = 21

type workstationInventory struct {
	team     string
	projects []string
	get      func(context.Context, string, any) error
	storage  func(context.Context, string, string, any) error
	reviews  map[string]SourceReview
}

func (s *Service) ConfigureWorkstation(ctx context.Context, team string, ids []string) error {
	if !s.available() || !validID(team) || !strings.HasPrefix(team, "team_") ||
		len(ids) == 0 || len(ids) > maxWorkstationProjects {
		return ErrInvalid
	}
	projects := slices.Clone(ids)
	slices.Sort(projects)
	for i, id := range projects {
		if !validID(id) || !strings.HasPrefix(id, "prj_") || (i > 0 && id == projects[i-1]) {
			return ErrInvalid
		}
	}
	cli := &workstationInventory{team: team, projects: projects, get: cliRead}
	r, err := s.Store.Get(ctx, workstationID)
	switch {
	case errors.Is(err, ErrNotFound):
		now := time.Now().UTC()
		r = &Record{Connection: Connection{
			ID: workstationID, Name: "Vercel CLI · workstation", TeamID: team,
			Identity: Identity{ID: team, Name: team, Scope: "team"},
			Enabled:  true, WorkstationCLI: true, Version: 1, ProjectIDs: projects,
			Credential: []byte{}, CreatedAt: now, UpdatedAt: now,
		}, Snapshot: Snapshot{Projects: []Project{}, Deployments: []Deployment{}}}
		if err = s.Store.Create(ctx, r); err != nil {
			return err
		}
	case err != nil:
		return err
	case !cli.matches(r):
		// Changing scope requires an explicit disconnect with the old configuration removed.
		return ErrConflict
	}
	s.workstation = cli
	return nil
}

func (w *workstationInventory) matches(r *Record) bool {
	return w != nil && r.ID == workstationID && r.WorkstationCLI && !r.HasToken && len(r.Credential) == 0 &&
		r.TeamID == w.team && r.Identity.ID == w.team && r.Identity.Scope == "team" && slices.Equal(w.projects, r.ProjectIDs)
}

func (w *workstationInventory) fetch(ctx context.Context, r *Record) (*Snapshot, error) {
	if !w.matches(r) {
		return nil, ErrDisabled
	}
	out := &Snapshot{Projects: []Project{}, Deployments: []Deployment{}}
	targets := make(map[string]string)
	for _, id := range w.projects {
		var project struct {
			ID, AccountID, Name, Framework string
			Targets                        struct{ Production *struct{ ID string } }
		}
		if err := w.get(ctx, "/v9/projects/"+id+"?"+scopeQuery(w.team).Encode(), &project); err != nil {
			return nil, err
		}
		if project.ID != id || project.AccountID != w.team || strings.TrimSpace(project.Name) == "" {
			return nil, invalidResponse()
		}
		out.Projects = append(out.Projects, Project{ID: id, Name: displayText(project.Name, 256), Framework: displayText(project.Framework, 128)})
		if target := project.Targets.Production; target != nil && validProviderID(target.ID) {
			targets[id] = target.ID
		}
		rows, err := recentDeployments(w.team, id, true, func(q url.Values, value any) error {
			return w.get(ctx, "/v7/deployments?"+q.Encode(), value)
		})
		if err != nil {
			return nil, err
		}
		out.Deployments = append(out.Deployments, rows...)
	}
	if w.storage != nil {
		w.inspectDependencies(ctx, out, r.Snapshot, targets)
	}
	// Selected projects only. A team-wide discovery or permission count would be misleading.
	return out, nil
}

// Limit the complete stdout before decoding. Never return CLI stderr, a
// provider response body, or server credentials to the UI or application logs.
type limitedOutput struct{ data bytes.Buffer }

func (b *limitedOutput) Write(p []byte) (int, error) {
	if len(p) > maxBodyBytes-b.data.Len() {
		return 0, io.ErrShortBuffer
	}
	return b.data.Write(p)
}

func cliRead(ctx context.Context, path string, dst any) error {
	return cliJSON(ctx, dst, "api", path, "--method", "GET", "--raw", "--non-interactive")
}

func cliStorage(ctx context.Context, team, project string, dst any) error {
	return cliJSON(ctx, dst, "storage", "status", "--project", project, "--scope", team, "--json", "--non-interactive")
}

func cliJSON(ctx context.Context, dst any, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "vercel", args...)
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "LANG=C.UTF-8", "CI=1", "NO_COLOR=1", "VERCEL_TELEMETRY_DISABLED=1"}
	var buf limitedOutput
	cmd.Stdout = &buf
	cmd.WaitDelay = time.Second
	if err := cmd.Run(); err != nil {
		return &APIError{Code: "cli_unavailable", Message: "Vercel CLI read failed. Check the workstation login and selected projects."}
	}
	if json.Unmarshal(buf.data.Bytes(), dst) != nil {
		return invalidResponse()
	}
	return nil
}
