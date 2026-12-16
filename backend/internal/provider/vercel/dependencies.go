package vercel

import (
	"context"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// Dependency data lives in the same versioned snapshot as the deployments.
// The general provider view deliberately does not include this administrator data.
type ProjectDependencies struct {
	ProjectID         string              `json:"projectId"`
	Name              string              `json:"name"`
	FlowID            string              `json:"flowId,omitempty"`
	Framework         string              `json:"framework,omitempty"`
	ProductionID      string              `json:"productionId,omitempty"`
	ServiceState      string              `json:"serviceState"`
	ServiceObservedAt *time.Time          `json:"serviceObservedAt,omitempty"`
	Services          []ServiceDefinition `json:"services"`
	Stores            []StoreBinding      `json:"stores"`
	StorageState      string              `json:"storageState"`
	StorageObservedAt *time.Time          `json:"storageObservedAt,omitempty"`
	// Joined from private, release-specific notes on an authorized read.
	Review         *SourceReview `json:"review,omitempty"`
	ReviewOutdated bool          `json:"reviewOutdated,omitempty"`
}

type StoreBinding struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Product      string   `json:"product"`
	Kind         string   `json:"kind"`
	Environments []string `json:"environments"`
}

type DependencyInventory struct {
	Identity      Identity              `json:"-"`
	Projects      []ProjectDependencies `json:"projects"`
	LastSuccessAt *time.Time            `json:"lastSuccessAt,omitempty"`
	RefreshFailed bool                  `json:"refreshFailed"`
}

// Storage status includes many more fields. Never decode its credential mode,
// environment variables, prefixes, secret payloads or connection addresses.
type storageResponse struct {
	Stores *[]struct {
		ID, Name, Product, Type string
		Connections             *[]struct {
			Project      struct{ ID, Name string }
			Environments []string
		}
	}
}

var mapLabel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,95}$`)

func storageKind(product, kind string) string {
	if kind == "blob" {
		return "files"
	}
	if kind == "edge-config" || kind == "global-config" {
		return "configuration"
	}
	switch strings.ToLower(product) {
	case "neon", "neon postgres", "postgres", "vercel postgres", "supabase", "supabase postgres":
		return "postgresql"
	case "redis", "upstash redis", "vercel kv", "kv":
		return "redis"
	case "mongodb", "mongodb atlas", "turso", "planetscale", "mysql", "prisma postgres":
		return "database"
	default:
		return "resource"
	}
}

func (w *workstationInventory) readStores(ctx context.Context, p Project) ([]StoreBinding, error) {
	var response storageResponse
	if err := w.storage(ctx, w.team, p.ID, &response); err != nil {
		return nil, err
	}
	if response.Stores == nil || len(*response.Stores) > 128 {
		return nil, invalidResponse()
	}
	stores := []StoreBinding{}
	index := map[string]int{}
	for _, s := range *response.Stores {
		if s.Connections == nil || len(*s.Connections) > 256 {
			return nil, invalidResponse()
		}
		matched := false
		for _, binding := range *s.Connections {
			// A shared store can link other projects.
			if binding.Project.ID != p.ID {
				continue
			}
			matched = true
			if binding.Project.Name != p.Name || !validProviderID(s.ID) || !mapLabel.MatchString(s.Name) || !mapLabel.MatchString(s.Product) || len(binding.Environments) == 0 || len(binding.Environments) > 32 {
				return nil, invalidResponse()
			}
			i, ok := index[s.ID]
			if !ok {
				i = len(stores)
				index[s.ID] = i
				stores = append(stores, StoreBinding{ID: s.ID, Name: s.Name, Product: s.Product, Kind: storageKind(s.Product, s.Type)})
			}
			item := &stores[i]
			if item.Name != s.Name || item.Product != s.Product || item.Kind != storageKind(s.Product, s.Type) {
				return nil, invalidResponse()
			}
			for _, env := range binding.Environments {
				if !validProviderID(env) || len(env) > 64 {
					return nil, invalidResponse()
				}
				if !slices.Contains(item.Environments, env) {
					item.Environments = append(item.Environments, env)
				}
			}
			slices.Sort(item.Environments)
		}
		if !matched {
			return nil, invalidResponse()
		}
	}
	sort.Slice(stores, func(i, j int) bool {
		if stores[i].Name == stores[j].Name {
			return stores[i].ID < stores[j].ID
		}
		return stores[i].Name < stores[j].Name
	})
	return stores, nil
}

func (w *workstationInventory) readServices(ctx context.Context, project Project, id string) ([]ServiceDefinition, error) {
	var data struct {
		ID, ProjectID, OwnerID, TeamID string
		Project                        *struct{ ID string }
		Services                       *[]serviceWire
	}
	if err := w.get(ctx, "/v13/deployments/"+id+"?"+scopeQuery(w.team).Encode(), &data); err != nil {
		return nil, err
	}
	if data.Project != nil {
		if data.ProjectID != "" && data.ProjectID != data.Project.ID {
			return nil, invalidResponse()
		}
		data.ProjectID = data.Project.ID
	}
	if data.ID != id || data.ProjectID != project.ID || (data.OwnerID != "" && data.OwnerID != w.team) || (data.TeamID != "" && data.TeamID != w.team) || (data.OwnerID == "" && data.TeamID == "") {
		return nil, invalidResponse()
	}
	defs, _, err := serviceDefinitions(data.Services, false)
	if err != nil {
		return nil, err
	}
	for _, d := range defs {
		if !mapLabel.MatchString(d.Name) || (d.Framework != "" && !mapLabel.MatchString(d.Framework)) || (d.Runtime != "" && !mapLabel.MatchString(d.Runtime)) {
			return nil, invalidResponse()
		}
	}
	return defs, nil
}

func dependencyTime(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	cp := *t
	return &cp
}

func cloneDependencies(rows []ProjectDependencies) []ProjectDependencies {
	result := slices.Clone(rows)
	for i, p := range rows {
		row := &result[i]
		row.Stores = slices.Clone(p.Stores)
		for j, store := range p.Stores {
			row.Stores[j].Environments = slices.Clone(store.Environments)
		}
		row.Services = slices.Clone(p.Services)
		row.StorageObservedAt = dependencyTime(p.StorageObservedAt)
		row.ServiceObservedAt = dependencyTime(p.ServiceObservedAt)
		row.Review = nil
	}
	return result
}

// Only after the core inventory is complete. The two readers share the sync
// deadline. A failed optional observation cannot erase a previous good one.
func (w *workstationInventory) inspectDependencies(ctx context.Context, out *Snapshot, old Snapshot, targets map[string]string) {
	previous := make(map[string]ProjectDependencies)
	for _, p := range cloneDependencies(old.Dependencies) {
		previous[p.ProjectID] = p
	}
	out.Dependencies = make([]ProjectDependencies, len(out.Projects))
	jobs := make(chan int, len(out.Projects))
	for i := range out.Projects {
		jobs <- i
	}
	close(jobs)
	var wg sync.WaitGroup
	for worker := 0; worker < min(2, len(out.Projects)); worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				project := out.Projects[i]
				target := targets[project.ID]
				p := ProjectDependencies{ProjectID: project.ID, Name: project.Name, ProductionID: target, Framework: project.Framework,
					StorageState: "unavailable", ServiceState: "unavailable", Stores: []StoreBinding{}, Services: []ServiceDefinition{}}
				prior := previous[p.ProjectID]
				if prior.StorageObservedAt != nil {
					p.StorageState = "stale"
					p.Stores = prior.Stores
					p.StorageObservedAt = prior.StorageObservedAt
				}
				if ctx.Err() == nil {
					if stores, err := w.readStores(ctx, project); err == nil {
						now := time.Now().UTC()
						p.Stores, p.StorageObservedAt, p.StorageState = stores, &now, "observed"
					}
				}
				if target == "" {
					p.ServiceState = "no-production"
				} else {
					if target == prior.ProductionID && prior.ServiceObservedAt != nil {
						p.Services, p.ServiceObservedAt, p.ServiceState = prior.Services, prior.ServiceObservedAt, "stale"
					}
					if ctx.Err() == nil {
						if services, err := w.readServices(ctx, project, target); err == nil {
							now := time.Now().UTC()
							p.Services, p.ServiceObservedAt, p.ServiceState = services, &now, "observed"
							if len(services) == 0 {
								p.ServiceState = "application"
								if project.Framework == "services" {
									p.ServiceState = "unavailable"
									p.ServiceObservedAt = nil
								}
							}
						}
					}
				}
				out.Dependencies[i] = p
			}
		}()
	}
	wg.Wait()
	// Project the verified service list only onto its exact deployment.
	// This also feeds the existing Services page, without any storage labels.
	for i, p := range out.Dependencies {
		if p.ProductionID == "" {
			continue
		}
		out.Projects[i].Details = &ProjectDetails{ProductionDeploymentID: p.ProductionID, ObservedAt: time.Now().UTC()}
		for j := range out.Deployments {
			d := &out.Deployments[j]
			if d.ProjectID != p.ProjectID || d.ID != p.ProductionID || p.ServiceObservedAt == nil {
				continue
			}
			d.Details = &DeploymentDetails{Services: slices.Clone(p.Services), ServicesKnown: len(p.Services) > 0,
				ApplicationObserved: true, ObservedAt: *p.ServiceObservedAt}
			if p.ServiceState == "stale" {
				d.Details.Error = detailsFailure
			}
		}
	}
}

func (s *Service) WorkstationDependencies(ctx context.Context) (*DependencyInventory, error) {
	out := &DependencyInventory{Projects: []ProjectDependencies{}}
	if !s.available() {
		return nil, ErrUnavailable
	}
	if s.workstation == nil {
		return out, nil
	}
	r, err := s.Store.Get(ctx, workstationID)
	if err != nil {
		return nil, err
	}
	if !s.workstation.matches(r) || !r.Enabled {
		return out, nil
	}
	out.Identity = r.Identity
	out.RefreshFailed = r.SyncError != ""
	out.LastSuccessAt = dependencyTime(r.LastSuccessAt)
	projects := make(map[string]Project)
	for _, p := range r.Snapshot.Projects {
		projects[p.ID] = p
	}
	production := map[string]string{}
	for _, row := range r.Snapshot.Dependencies {
		project, ok := projects[row.ProjectID]
		_, duplicate := production[row.ProjectID]
		if !ok || project.Name != row.Name || !slices.Contains(r.ProjectIDs, row.ProjectID) || duplicate {
			return nil, ErrInvalid
		}
		if row.ProductionID != "" && (project.Details == nil || project.Details.ProductionDeploymentID != row.ProductionID) {
			return nil, ErrInvalid
		}
		production[row.ProjectID] = row.ProductionID
	}
	for _, row := range cloneDependencies(r.Snapshot.Dependencies) {
		if review, ok := s.workstation.reviews[row.ProjectID]; ok {
			if review.matches(row, r.Snapshot.Deployments) {
				row.Review = review.copyFor(row.Stores, production)
			} else {
				row.ReviewOutdated = true
			}
		}
		out.Projects = append(out.Projects, row)
	}
	sort.Slice(out.Projects, func(i, j int) bool { return out.Projects[i].Name < out.Projects[j].Name })
	return out, nil
}
