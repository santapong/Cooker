package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPresetCLIWorkflow(t *testing.T) {
	const preset = `{"id":"build-image","name":"Build an image","category":"build","schema":{"stages":[{"id":"build","type":"build"}]}}`
	var creates atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer ck_fixture" {
			t.Errorf("unexpected Authorization header")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/templates":
			fmt.Fprint(w, "["+preset+"]")
		case "GET /api/v1/templates/build-image":
			fmt.Fprint(w, preset)
		case "POST /api/v1/pipelines/from-template/build-image":
			creates.Add(1)
			if got := r.Header.Get("Content-Type"); got != "application/json" {
				t.Errorf("Content-Type = %q", got)
			}
			var request createFromPresetRequest
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Errorf("decode create request: %v", err)
			} else if request.Name != "test image" || request.Description != "CI build" {
				t.Errorf("unexpected create request: %+v", request)
			}
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"templateId":"build-image","pipeline":{"id":"p1","name":"test image"}}`)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	code, out, stderr := runArgs(srv, "ck_fixture", "--json", "pipelines", "presets")
	var summaries []map[string]any
	if err := json.Unmarshal([]byte(out), &summaries); code != 0 || err != nil || len(summaries) != 1 || summaries[0]["id"] != "build-image" || summaries[0]["schema"] != nil {
		t.Fatalf("list exit %d, output %q, error %v, stderr %q", code, out, err, stderr)
	}

	code, out, stderr = runArgs(srv, "ck_fixture", "--json", "pipelines", "preset", "build-image")
	var inspection struct {
		Schema struct {
			Stages []struct {
				ID string `json:"id"`
			} `json:"stages"`
		} `json:"schema"`
	}
	if err := json.Unmarshal([]byte(out), &inspection); code != 0 || err != nil || len(inspection.Schema.Stages) != 1 || inspection.Schema.Stages[0].ID != "build" {
		t.Fatalf("inspect exit %d, output %q, error %v, stderr %q", code, out, err, stderr)
	}

	code, out, stderr = runArgs(srv, "ck_fixture", "--json", "pipelines", "from-preset", "build-image", "--name", "test image", "--description", "CI build")
	var created createFromPresetResponse
	if err := json.Unmarshal([]byte(out), &created); code != 0 || err != nil || created.TemplateID != "build-image" || created.Pipeline.ID != "p1" || creates.Load() != 1 {
		t.Fatalf("create exit %d, output %q, error %v, stderr %q, calls %d", code, out, err, stderr, creates.Load())
	}
}

func TestPresetCLIRejectsInvalidCreateBeforeRequest(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	}))
	defer srv.Close()

	for _, args := range [][]string{
		{"build-image"},
		{"build-image", "--name", "  "},
		{"..", "--name", "test image"},
	} {
		code, _, stderr := runArgs(srv, "ck_fixture", append([]string{"pipelines", "from-preset"}, args...)...)
		if code != 2 || !strings.Contains(stderr, "--name") {
			t.Errorf("args %q exit %d, stderr %q", args, code, stderr)
		}
	}
}
