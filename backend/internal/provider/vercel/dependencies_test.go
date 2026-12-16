package vercel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const mapFixture = `{"teamId":"team_owned","projects":[{"projectId":"prj_owned","deploymentId":"dpl_a",
 "components":[{"name":"web","kind":"Application","reference":"web/app.ts:4"},{"name":"api","kind":"Go","parent":"web","via":"Routes /api","reference":"vercel.json"}],
 "consumers":[{"service":"api","storeId":"store_main","reference":"server/main.go:31"}]}]}`
const storeFixture = `{"stores":[
 {"id":"store_main","type":"integration","name":"shop-db","product":"Neon","metadata":"not-public",
 "connections":[{"project":{"id":"prj_other","name":"other"},"environments":["development"]},
 {"project":{"id":"prj_owned","name":"shop"},"environments":["production","preview"],"environmentVariables":["PRIVATE_KEY"],"auth":"hidden-value"}]},
 {"id":"store_file","type":"blob","name":"uploads","product":"Vercel Blob","connections":[{"project":{"id":"prj_owned","name":"shop"},"environments":["production"]}]}
]}`

func TestWorkstationMapsStayScopedAndFailIndependently(t *testing.T) {
	ctx := context.Background()
	s, _, _ := newFixture(t, NewMemory())
	if err := s.ConfigureWorkstation(ctx, "team_owned", []string{"prj_owned"}); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "review.json")
	if err := os.WriteFile(p, []byte(mapFixture), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.EnableDependencyMaps(p); err != nil {
		t.Fatal(err)
	}
	target := "dpl_a"
	unavailable := false
	s.workstation.get = func(_ context.Context, path string, dst any) error {
		u, err := url.Parse(path)
		if err != nil || u.Query().Get("teamId") != "team_owned" {
			return ErrInvalid
		}
		switch u.Path {
		case "/v9/projects/prj_owned":
			return json.Unmarshal([]byte(fmt.Sprintf(`{"id":"prj_owned","name":"shop","accountId":"team_owned","framework":"services","env":[{"value":"canary"}],"targets":{"production":{"id":%q}}}`, target)), dst)
		case "/v7/deployments":
			return json.Unmarshal([]byte(fmt.Sprintf(`{"deployments":[{"uid":%q,"projectId":"prj_owned","state":"READY","target":"production","created":1760000000000}],"pagination":{"count":1,"next":null}}`, target)), dst)
		case "/v13/deployments/" + target:
			if unavailable {
				return errors.New("private-store-canary")
			}
			return json.Unmarshal([]byte(fmt.Sprintf(`{"id":%q,"projectId":"prj_owned","ownerId":"team_owned","services":[{"name":"web","framework":"nextjs"},{"name":"api","runtime":"go","url":"canary"}]}`, target)), dst)
		}
		return ErrInvalid
	}
	s.workstation.storage = func(_ context.Context, team, id string, dst any) error {
		if id != "prj_owned" || team != "team_owned" {
			return ErrInvalid
		}
		if unavailable {
			return errors.New("private-store-canary")
		}
		return json.Unmarshal([]byte(storeFixture), dst)
	}
	refresh := func() ProjectDependencies {
		t.Helper()
		conn, err := s.Sync(ctx, workstationID, true)
		if err != nil || conn.SyncError != "" {
			t.Fatalf("inventory error %v %#v", err, conn)
		}
		v, err := s.WorkstationDependencies(ctx)
		if err != nil || len(v.Projects) != 1 {
			t.Fatal(err, v)
		}
		b, _ := json.Marshal(v)
		for _, marker := range []string{"canary", "hidden-value", "PRIVATE_KEY", "not-public", "prj_other", "team_owned"} {
			if strings.Contains(string(b), marker) {
				t.Fatalf("unexpected field %q", marker)
			}
		}
		return v.Projects[0]
	}
	first := refresh()
	if first.StorageState != "observed" || first.ServiceState != "observed" || len(first.Stores) != 2 || first.Stores[0].Kind != "postgresql" || len(first.Stores[0].Environments) != 2 || first.Stores[1].Kind != "files" || first.Review == nil || len(first.Review.Consumers) != 1 || len(first.Services) != 2 {
		t.Fatalf("bad map %#v", first)
	}
	first.Stores[0].Environments[0] = "mutated"
	first.Review.Components[0].Name = "mutated"
	public, err := s.View(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(public)
	if strings.Contains(string(b), "shop-db") || strings.Contains(string(b), "store_main") || strings.Contains(string(b), "web/app.ts") {
		t.Fatal("private map in public inventory")
	}
	if len(public.Deployments) != 1 || public.Deployments[0].Details == nil || !public.Deployments[0].Details.ServicesKnown {
		t.Fatal("verified services absent from catalog")
	}
	unavailable = true
	retained := refresh()
	if retained.StorageState != "stale" || retained.ServiceState != "stale" || !retained.StorageObservedAt.Equal(*first.StorageObservedAt) || retained.Review.Components[0].Name != "web" || retained.Stores[0].Environments[0] == "mutated" {
		t.Fatal("stale attribution or mutation")
	}
	target = "dpl_replacement"
	next := refresh()
	if next.Review != nil || !next.ReviewOutdated || len(next.Services) != 0 || next.ServiceState != "unavailable" {
		t.Fatal("previous release applied to new deployment")
	}
	s.workstation = nil
	v, err := s.WorkstationDependencies(ctx)
	if err != nil || len(v.Projects) != 0 {
		t.Fatal("retired profile leaked", err)
	}
}

func TestReviewPinnedToDeployment(t *testing.T) {
	r := SourceReview{ProjectID: "prj_a", DeploymentID: "dpl_a", Revision: strings.Repeat("b", 40)}
	p := ProjectDependencies{ProjectID: r.ProjectID, ProductionID: r.DeploymentID}
	d := Deployment{ID: p.ProductionID, ProjectID: p.ProjectID, GitCommitSHA: r.Revision}
	if !r.matches(p, []Deployment{d}) || !r.matches(p, nil) {
		t.Fatal("exact deployment should match even outside history")
	}
	d.GitCommitSHA = strings.Repeat("c", 40)
	if r.matches(p, []Deployment{d}) {
		t.Fatal("ignored conflicting revision")
	}
	d.GitCommitSHA = ""
	d.ProjectID = "prj_b"
	if r.matches(p, []Deployment{d}) {
		t.Fatal("ignored conflicting project")
	}
}

func TestMapReviewConstraints(t *testing.T) {
	w := workstationInventory{projects: []string{"prj_owned"}, team: "team_owned"}
	for _, tc := range [][2]string{{"team_owned", "team_wrong"}, {"prj_owned", "prj_wrong"}, {"web/app.ts:4", "../../data"}, {"web/app.ts:4", "web/.env"}, {"web/app.ts:4", "https://unsafe"}, {"\"parent\":\"web\"", "\"parent\":\"api\""}, {"\"via\":", "\"possiblePeer\":\"prj_other\",\"via\":"}, {"\"via\":", "\"url\":\"hidden\",\"via\":"}, {"server/main.go:31", "user:secret@host"}} {
		if _, err := w.parseReviews([]byte(strings.ReplaceAll(mapFixture, tc[0], tc[1]))); err == nil {
			t.Fatal("accepted invalid review", tc[1])
		}
	}
	other := workstationInventory{projects: []string{"prj_owned", "prj_external"}, team: "team_owned"}
	peer := strings.Replace(mapFixture, `"via":`, `"possiblePeer":"prj_external","via":`, 1)
	if _, err := other.parseReviews([]byte(peer)); err == nil {
		t.Fatal("an unverified peer cannot be a database client")
	}
	r, err := w.parseReviews([]byte(mapFixture))
	if err != nil {
		t.Fatal(err)
	}
	if len(r["prj_owned"].copyFor([]StoreBinding{{ID: "store_main", Environments: []string{"development"}}}, nil).Consumers) != 0 {
		t.Fatal("development binding became production")
	}
}

func TestPeerCheckRequiresMatchingReleases(t *testing.T) {
	w := workstationInventory{team: "team_owned", projects: []string{"prj_owned", "prj_other"}}
	v := reviewFile{TeamID: w.team, Projects: []SourceReview{{
		ProjectID: w.projects[0], DeploymentID: "dpl_web", Revision: strings.Repeat("a", 40),
		Components: []ReviewedComponent{{Name: "client", Kind: "API", Reference: "app.ts:6", PossiblePeer: "prj_other",
			PeerCheck: &PeerCheck{DeploymentID: "dpl_api", Method: "public-client", CheckedAt: time.Now().Add(-time.Hour)}}},
	}}}
	parse := func() (SourceReview, error) {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		m, err := w.parseReviews(b)
		return m[w.projects[0]], err
	}
	for _, method := range []string{"public-client", "health-correlation"} {
		v.Projects[0].Components[0].PeerCheck.Method = method
		r, err := parse()
		if err != nil {
			t.Fatal(err)
		}
		current := r.copyFor(nil, map[string]string{"prj_other": "dpl_api"})
		if current.Components[0].PeerCheck == nil {
			t.Fatal("expected pinned observation")
		}
		current.Components[0].PeerCheck.Method = "edited"
		if r.Components[0].PeerCheck.Method != method {
			t.Fatal("read mutated source notes")
		}
		for _, scope := range []map[string]string{nil, {"prj_other": "dpl_changed"}, {"prj_third": "dpl_api"}} {
			peer := r.copyFor(nil, scope).Components[0]
			if peer.PeerCheck != nil || peer.PossiblePeer != "prj_other" {
				t.Fatal("expected only an unverified candidate")
			}
		}
	}
	n := &v.Projects[0].Components[0]
	good := *n.PeerCheck
	for _, bad := range []PeerCheck{
		{DeploymentID: "dpl_api", Method: "public-client"},
		{DeploymentID: "dpl_web", Method: "public-client", CheckedAt: good.CheckedAt},
		{DeploymentID: "dpl_api", Method: "configuration", CheckedAt: good.CheckedAt},
		{DeploymentID: "dpl_api", Method: "public-client", CheckedAt: time.Now().Add(time.Hour)},
		{DeploymentID: "https://invalid", Method: "public-client", CheckedAt: good.CheckedAt},
	} {
		n.PeerCheck = &bad
		if _, err := parse(); err == nil {
			t.Fatal("accepted malformed observation")
		}
	}
	n.PeerCheck = &good
	n.PossiblePeer = ""
	if _, err := parse(); err == nil {
		t.Fatal("accepted orphan check")
	}
}

func TestStorageIdentityAndUnknowns(t *testing.T) {
	project := Project{ID: "prj_owned", Name: "shop"}
	for _, body := range []string{`{}`, `{"stores":null}`, strings.ReplaceAll(storeFixture, "prj_owned", "prj_mismatch"), strings.ReplaceAll(storeFixture, "\"shop\"", "\"another\""), strings.ReplaceAll(storeFixture, "shop-db", "postgres://private")} {
		w := workstationInventory{storage: func(_ context.Context, _, _ string, dst any) error { return json.Unmarshal([]byte(body), dst) }}
		if _, err := w.readStores(context.Background(), project); err == nil {
			t.Fatal("invalid storage response accepted")
		}
	}
	for _, mismatch := range []string{"ownerId", "projectId", "id"} {
		w := workstationInventory{get: func(_ context.Context, _ string, dst any) error {
			row := map[string]string{"id": "dpl_a", "projectId": project.ID, "ownerId": "team_owned"}
			row[mismatch] = "other"
			b, _ := json.Marshal(row)
			return json.Unmarshal(b, dst)
		}, team: "team_owned"}
		if _, err := w.readServices(context.Background(), project, "dpl_a"); err == nil {
			t.Fatal("unbound services accepted")
		}
	}
}
