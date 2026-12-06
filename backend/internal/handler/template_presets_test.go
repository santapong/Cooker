package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/santapong/cooker/internal/model"
	"github.com/santapong/cooker/internal/templates"
)

func TestPipelinePresetCatalogAndCreation(t *testing.T) {
	h := newTestHandler(t)
	r := gin.New()
	r.GET("/templates", h.ListTemplates)
	r.GET("/templates/:id", h.GetTemplate)
	r.POST("/pipelines/from-template/:id", h.CreatePipelineFromTemplate)

	list := httptest.NewRecorder()
	r.ServeHTTP(list, newRequest(http.MethodGet, "/templates", nil))
	var presets []templates.Template
	if list.Code != http.StatusOK {
		t.Fatalf("list: %d %s", list.Code, list.Body.String())
	}
	if err := json.Unmarshal(list.Body.Bytes(), &presets); err != nil {
		t.Fatal(err)
	}
	if len(presets) != 2 || presets[0].ID != "build-image" || presets[1].ID != "review-publish" {
		t.Fatalf("catalog returned %+v", presets)
	}

	for _, preset := range presets {
		t.Run(preset.ID, func(t *testing.T) {
			detail := httptest.NewRecorder()
			r.ServeHTTP(detail, newRequest(http.MethodGet, "/templates/"+preset.ID, nil))
			if detail.Code != http.StatusOK {
				t.Fatalf("detail: %d %s", detail.Code, detail.Body.String())
			}
			var definition model.Pipeline
			if err := json.Unmarshal(preset.Schema, &definition); err != nil {
				t.Fatal(err)
			}
			create := httptest.NewRecorder()
			r.ServeHTTP(create, newRequest(http.MethodPost, "/pipelines/from-template/"+preset.ID, map[string]string{"name": "fixture"}))
			if create.Code != http.StatusCreated {
				t.Fatalf("create: %d %s", create.Code, create.Body.String())
			}
			var created struct {
				TemplateID string         `json:"templateId"`
				Pipeline   model.Pipeline `json:"pipeline"`
			}
			if err := json.Unmarshal(create.Body.Bytes(), &created); err != nil {
				t.Fatal(err)
			}
			p := created.Pipeline
			if created.TemplateID != preset.ID || p.ID == "" || p.Name != "fixture" || p.Version != 1 {
				t.Fatalf("unexpected creation response: %+v", created)
			}
			if len(p.Stages) != len(definition.Stages) || len(p.Edges) != len(definition.Edges) {
				t.Fatalf("created graph has %d stages and %d edges", len(p.Stages), len(p.Edges))
			}
			for i, stage := range p.Stages {
				if stage.ID == definition.Stages[i].ID || stage.Type != definition.Stages[i].Type {
					t.Fatalf("stage %d was copied incorrectly: %+v", i, stage)
				}
			}
			if preset.ID == "review-publish" {
				if p.Stages[1].Type != model.StageTypeApproval || p.Edges[1].Source != p.Stages[1].ID || p.Edges[1].Target != p.Stages[2].ID {
					t.Fatalf("push is not gated by approval: %+v", p)
				}
			}
		})
	}
}

func TestDisabledPipelinePresetCannotBeUsed(t *testing.T) {
	h := newTestHandler(t)
	h.Templates = templates.NewMemoryStore()
	if err := h.Templates.Create(t.Context(), templates.Template{ID: "disabled", Name: "Disabled", Enabled: false}); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	r.GET("/templates/:id", h.GetTemplate)
	r.POST("/pipelines/from-template/:id", h.CreatePipelineFromTemplate)

	for _, request := range []struct{ method, path string }{
		{http.MethodGet, "/templates/disabled"},
		{http.MethodPost, "/pipelines/from-template/disabled"},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, newRequest(request.method, request.path, map[string]string{"name": "fixture"}))
		if w.Code != http.StatusNotFound {
			t.Fatalf("%s %s: %d %s", request.method, request.path, w.Code, w.Body.String())
		}
	}
}
