package vercel

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Source observations are intentionally separate from provider facts. No
// repository, user-supplied executable or environment value is read on sync.
// Components are ordered parents-first so the rendered graph is acyclic.
type SourceReview struct {
	ProjectID    string              `json:"projectId"`
	DeploymentID string              `json:"deploymentId"`
	Revision     string              `json:"revision,omitempty"`
	Components   []ReviewedComponent `json:"components"`
	Consumers    []StoreConsumer     `json:"consumers"`
	Note         string              `json:"note,omitempty"`
}

type ReviewedComponent struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Parent    string `json:"parent,omitempty"`
	Via       string `json:"via,omitempty"`
	Reference string `json:"reference"`
	// Keep tentative links distinct from a check of both deployed revisions.
	PossiblePeer string     `json:"possiblePeer,omitempty"`
	PeerCheck    *PeerCheck `json:"peerCheck,omitempty"`
}

// A private operator observation, never a credential or an arbitrary URL.
// The enclosing source review pins the caller, this record pins the destination.
type PeerCheck struct {
	DeploymentID string    `json:"deploymentId"`
	Method       string    `json:"method"`
	CheckedAt    time.Time `json:"checkedAt"`
}

type StoreConsumer struct {
	StoreID   string `json:"storeId"`
	Service   string `json:"service"`
	Reference string `json:"reference"`
}

type reviewFile struct {
	TeamID   string         `json:"teamId"`
	Projects []SourceReview `json:"projects"`
}

// A deployment is immutable. Discard an observation if a returned Git
// revision contradicts it, even when the deployment identifier still matches.
func (r SourceReview) matches(p ProjectDependencies, deployments []Deployment) bool {
	if r.ProjectID != p.ProjectID || r.DeploymentID == "" || r.DeploymentID != p.ProductionID {
		return false
	}
	for _, d := range deployments {
		if d.ID != r.DeploymentID {
			continue
		}
		if d.ProjectID != r.ProjectID || (r.Revision != "" && d.GitCommitSHA != "" && !strings.EqualFold(r.Revision, d.GitCommitSHA)) {
			return false
		}
	}
	return true
}

func (r SourceReview) copyFor(stores []StoreBinding, production map[string]string) *SourceReview {
	r.Components = slices.Clone(r.Components)
	for i := range r.Components {
		n := &r.Components[i]
		if check := n.PeerCheck; check != nil {
			n.PeerCheck = nil
			if production[n.PossiblePeer] == check.DeploymentID && check.DeploymentID != "" {
				value := *check
				n.PeerCheck = &value
			}
		}
	}
	filtered := []StoreConsumer{}
	for _, c := range r.Consumers {
		if slices.ContainsFunc(stores, func(store StoreBinding) bool {
			return store.ID == c.StoreID && slices.Contains(store.Environments, "production")
		}) {
			filtered = append(filtered, c)
		}
	}
	r.Consumers = filtered
	return &r
}

var sourceRef = regexp.MustCompile(`^[a-zA-Z0-9_@][a-zA-Z0-9_./@()\[\]-]{0,155}(:[1-9][0-9]{0,5})?$`)
var revision = regexp.MustCompile(`^[a-f0-9]{40}$`)
var reviewText = regexp.MustCompile(`^[a-zA-Z0-9 /.,()_+-]{0,180}$`)

func validRef(v string) bool {
	return sourceRef.MatchString(v) && !strings.Contains(v, "..") && !strings.Contains(v, "//") && !strings.Contains(strings.ToLower(v), ".env")
}

func (w *workstationInventory) parseReviews(b []byte) (map[string]SourceReview, error) {
	var file reviewFile
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&file) != nil || d.Decode(&struct{}{}) != io.EOF || file.TeamID != w.team || len(file.Projects) > len(w.projects) {
		return nil, ErrInvalid
	}
	m := make(map[string]SourceReview)
	for _, r := range file.Projects {
		_, dup := m[r.ProjectID]
		if dup || !slices.Contains(w.projects, r.ProjectID) || !validProviderID(r.DeploymentID) || !strings.HasPrefix(r.DeploymentID, "dpl_") ||
			(r.Revision != "" && !revision.MatchString(r.Revision)) || !reviewText.MatchString(r.Note) || len(r.Components) == 0 || len(r.Components) > 25 || len(r.Consumers) > 24 {
			return nil, ErrInvalid
		}
		names := map[string]bool{}
		peers := map[string]bool{}
		for _, n := range r.Components {
			if !mapLabel.MatchString(n.Name) || !mapLabel.MatchString(n.Kind) || names[n.Name] || !validRef(n.Reference) ||
				(n.Parent != "" && (!names[n.Parent] || peers[n.Parent])) || (n.Parent == "") != (n.Via == "") || !reviewText.MatchString(n.Via) ||
				(n.PossiblePeer != "" && (n.PossiblePeer == r.ProjectID || !slices.Contains(w.projects, n.PossiblePeer))) {
				return nil, ErrInvalid
			}
			if c := n.PeerCheck; c != nil {
				if n.PossiblePeer == "" || r.Revision == "" || !validProviderID(c.DeploymentID) ||
					!strings.HasPrefix(c.DeploymentID, "dpl_") || c.DeploymentID == r.DeploymentID ||
					(c.Method != "public-client" && c.Method != "health-correlation") ||
					c.CheckedAt.IsZero() || c.CheckedAt.After(time.Now()) {
					return nil, ErrInvalid
				}
			}
			names[n.Name] = true
			peers[n.Name] = n.PossiblePeer != ""
		}
		seen := map[string]bool{}
		for _, c := range r.Consumers {
			if !names[c.Service] || peers[c.Service] || !validRef(c.Reference) || !validProviderID(c.StoreID) || seen[c.StoreID] {
				return nil, ErrInvalid
			}
			seen[c.StoreID] = true
		}
		m[r.ProjectID] = r
	}
	return m, nil
}

// EnableDependencyMaps is called once at server boot for the existing
// workstation profile. The optional operator file must stay out of web assets.
func (s *Service) EnableDependencyMaps(path string) error {
	if s.workstation == nil {
		return ErrDisabled
	}
	if path != "" {
		const limit = 128 << 10
		stat, err := os.Lstat(path)
		if err != nil || !stat.Mode().IsRegular() || stat.Mode().Perm()&0077 != 0 || stat.Size() > limit {
			return ErrInvalid
		}
		f, err := os.Open(path)
		if err != nil {
			return ErrInvalid
		}
		defer f.Close()
		actual, err := f.Stat()
		if err != nil || !os.SameFile(stat, actual) || !actual.Mode().IsRegular() || actual.Mode().Perm()&0077 != 0 {
			return ErrInvalid
		}
		b, err := io.ReadAll(io.LimitReader(f, limit+1))
		if err != nil || len(b) > limit {
			return ErrInvalid
		}
		reviews, err := s.workstation.parseReviews(b)
		if err != nil {
			return err
		}
		s.workstation.reviews = reviews
	}
	s.workstation.storage = cliStorage
	return nil
}
