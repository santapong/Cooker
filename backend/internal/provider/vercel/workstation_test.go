package vercel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"testing"
)

func TestWorkstationInventoryIsManualAndReadOnly(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newFixture(t, NewMemory())
	for _, ids := range [][]string{nil, {"prj_a", "prj_a"}, {"other"}, {"prj_bad/scoped"}} {
		if err := service.ConfigureWorkstation(ctx, "team_ops", ids); !errors.Is(err, ErrInvalid) {
			t.Fatalf("accepted invalid list: %v", ids)
		}
	}
	if err := service.ConfigureWorkstation(ctx, "other", []string{"prj_a"}); !errors.Is(err, ErrInvalid) {
		t.Fatal("team required")
	}
	ids := []string{"prj_b", "prj_a"}
	if err := service.ConfigureWorkstation(ctx, "team_ops", ids); err != nil {
		t.Fatal(err)
	}
	if err := service.ConfigureWorkstation(ctx, "team_ops", ids); err != nil {
		t.Fatal("second startup", err)
	}
	if err := service.ConfigureWorkstation(ctx, "team_ops", []string{"prj_c"}); !errors.Is(err, ErrConflict) {
		t.Fatal("silent scope change")
	}
	record, err := service.Store.Get(ctx, workstationID)
	if err != nil || record.HasToken || len(record.Credential) != 0 || !record.WorkstationCLI {
		t.Fatal("must not persist a provider credential", err)
	}
	if _, err = service.token(record); !errors.Is(err, ErrDisabled) {
		t.Fatal("must never issue a publication token")
	}
	if _, err = service.Update(ctx, workstationID, UpdateRequest{Version: 1, ProjectIDs: &ids}); !errors.Is(err, ErrDisabled) {
		t.Fatal("managed selection accepted")
	}
	if err = service.Delete(ctx, workstationID, 1); !errors.Is(err, ErrDisabled) {
		t.Fatal("active workstation connection removed")
	}
	calls := 0
	wrongOwner := false
	service.workstation.get = func(_ context.Context, path string, out any) error {
		calls++
		u, err := url.Parse(path)
		if err != nil || u.Query().Get("teamId") != "team_ops" {
			t.Fatalf("invalid team query %s", path)
		}
		switch u.Path {
		case "/v9/projects/prj_a", "/v9/projects/prj_b":
			owner := "team_ops"
			if wrongOwner && strings.HasSuffix(u.Path, "prj_b") {
				owner = "team_other"
			}
			return json.Unmarshal([]byte(`{"name":"Frontend","id":"`+strings.TrimPrefix(u.Path, "/v9/projects/")+`","accountId":"`+owner+`"}`), out)
		case "/v7/deployments":
			id := u.Query().Get("projectId")
			if (id != "prj_a" && id != "prj_b") || u.Query().Get("limit") != "100" {
				t.Fatal("unscoped request")
			}
			return json.Unmarshal([]byte(`{"deployments":[{"uid":"dpl_`+id+`","projectId":"`+id+`","name":"app","state":"READY","url":"app.example","created":12000,"meta":{"githubCommitRef":"develop"}}],"pagination":{"count":1,"next":null}}`), out)
		default:
			t.Fatalf("unexpected CLI path %s", path)
		}
		return ErrInvalid
	}
	if _, err = service.Sync(ctx, workstationID, false); !errors.Is(err, ErrDisabled) || calls != 0 {
		t.Fatal("automatic sync reached the CLI")
	}
	conn, err := service.Sync(ctx, workstationID, true)
	if err != nil || conn.SyncError != "" || conn.LastSuccessAt == nil || conn.HasToken || conn.NextSyncAt != nil || calls != 4 {
		t.Fatalf("manual first sync: %v, %#v, calls %d", err, conn, calls)
	}
	first := *conn.LastSuccessAt
	v, err := service.View(ctx)
	if err != nil || len(v.Projects) != 2 || len(v.Deployments) != 2 {
		t.Fatal("wrong inventory", err)
	}
	wrongOwner = true
	stale, err := service.Sync(ctx, workstationID, true)
	if err != nil || stale.SyncError == "" || !stale.LastSuccessAt.Equal(first) || calls != 7 {
		t.Fatal("wrong owner should fail without partial refresh", err)
	}
	v, err = service.View(ctx)
	if err != nil || len(v.Projects) != 2 || len(v.Deployments) != 2 {
		t.Fatal("lost last good snapshot")
	}
	service.workstation = nil
	v, err = service.View(ctx)
	if err != nil || len(v.Projects) != 0 || len(v.Deployments) != 0 || len(v.Connections) != 1 || v.Connections[0].WorkstationCLI {
		t.Fatal("a server without workstation scope exposed a retained import", err)
	}
	if _, err = service.Sync(ctx, workstationID, true); !errors.Is(err, ErrDisabled) {
		t.Fatal("missing workstation config should fail closed")
	}
	admin, err := service.AdminConnections(ctx)
	if err != nil || len(admin) != 2 {
		t.Fatal("missing admin disconnect handle", err)
	}
	for _, item := range admin {
		if item.ID == workstationID {
			if item.Enabled || item.HasToken || item.TeamID != "" || item.Identity.ID != "" || len(item.ProjectIDs) != 0 || item.LastSuccessAt != nil {
				t.Fatal("inactive admin entry exposed inventory")
			}
			if err := service.Delete(ctx, item.ID, item.Version); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err = service.Store.Get(ctx, workstationID); !errors.Is(err, ErrNotFound) {
		t.Fatal("inactive connection still retained")
	}
}

func TestCLIRejectsMissingOrMismatchedProject(t *testing.T) {
	for _, id := range []string{"", "prj_other"} {
		_, err := recentDeployments("team_ops", "prj_target", true, func(_ url.Values, out any) error {
			return json.Unmarshal([]byte(`{"deployments":[{"uid":"dpl_one","projectId":"`+id+`","created":12000}],"pagination":{"count":1,"next":null}}`), out)
		})
		if err == nil {
			t.Fatal("accepted cross-project or unbound deployment")
		}
	}
	var b limitedOutput
	if _, err := b.Write(make([]byte, maxBodyBytes+1)); !errors.Is(err, io.ErrShortBuffer) || b.data.Len() != 0 {
		t.Fatal("output limit did not apply")
	}
}

func TestWorkstationProjectLimitIsIndependentOfTokenConnections(t *testing.T) {
	ctx := context.Background()
	service, _, token := newFixture(t, NewMemory())
	ids := make([]string, 21)
	for i := range ids {
		ids[i] = fmt.Sprintf("prj_%02d", i)
	}
	if _, err := service.Update(ctx, token.ID, UpdateRequest{Version: token.Version, ProjectIDs: &ids}); !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "at most 20 projects") {
		t.Fatalf("21 projects on a token connection: %v", err)
	}
	if err := service.ConfigureWorkstation(ctx, "team_ops", append(ids, "prj_extra")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("22 projects on the workstation: %v", err)
	}
	if err := service.ConfigureWorkstation(ctx, "team_ops", ids); err != nil {
		t.Fatal(err)
	}
	if err := service.ConfigureWorkstation(ctx, "team_ops", ids[:20]); !errors.Is(err, ErrConflict) {
		t.Fatal("scope change must still require disconnect")
	}
	seen := make(map[string]int)
	service.workstation.get = func(_ context.Context, path string, out any) error {
		u, err := url.Parse(path)
		if err != nil || u.Query().Get("teamId") != "team_ops" {
			t.Fatalf("unexpected scope: %s", path)
		}
		if strings.HasPrefix(u.Path, "/v9/projects/") {
			id := strings.TrimPrefix(u.Path, "/v9/projects/")
			return json.Unmarshal([]byte(fmt.Sprintf(`{"id":%q,"accountId":"team_ops","name":%q}`, id, id)), out)
		}
		if u.Path != "/v7/deployments" {
			t.Fatalf("unexpected CLI path: %s", path)
		}
		seen[u.Query().Get("projectId")]++
		return json.Unmarshal([]byte(`{"deployments":[],"pagination":{"count":0,"next":null}}`), out)
	}
	if c, err := service.Sync(ctx, workstationID, true); err != nil || c.SyncError != "" || c.LastSuccessAt == nil || len(seen) != len(ids) {
		t.Fatalf("manual CLI sync: %v, %d projects", err, len(seen))
	}
	for _, id := range ids {
		if seen[id] != 1 {
			t.Fatalf("reads for %s: %d", id, seen[id])
		}
	}
}
