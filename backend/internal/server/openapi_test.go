package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gopkg.in/yaml.v3"

	"github.com/santapong/cooker/internal/auth"
	"github.com/santapong/cooker/internal/auth/local"
	"github.com/santapong/cooker/internal/config"
	"github.com/santapong/cooker/internal/handler"
	"github.com/santapong/cooker/internal/store/memory"
)

// Only the versioned REST interface belongs to this contract. The web app,
// probes, webhooks and WebSockets have separate registration and auth rules.
func TestOpenAPIV1Routes(t *testing.T) {
	type parameter struct {
		Ref      string `yaml:"$ref"`
		In, Name string
		Required bool
	}
	type operation struct {
		Summary    string
		ID         string `yaml:"operationId"`
		Parameters []parameter
		Responses  map[string]map[string]any
		Security   []map[string][]string
		Role       string `yaml:"x-required-role"`
	}
	var doc struct {
		Security   []map[string][]string
		Components struct{ Parameters map[string]parameter }
		Paths      map[string]struct {
			Parameters           []parameter
			Summary, Description string
			Methods              map[string]operation `yaml:",inline"`
		}
	}
	raw, err := os.ReadFile("../../../docs/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Security) != 1 || doc.Security[0]["bearerAuth"] == nil {
		t.Fatal("expect bearerAuth as the default for /api/v1")
	}

	checkOpenAPIRefs(t, raw)

	// Enable local auth so conditional routes exist and dev-mode authentication
	// cannot mask an accidentally public endpoint. All data is process-local.
	issuer, err := local.NewIssuer(make([]byte, 32), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	mw, err := auth.NewMiddleware(context.Background(), config.OIDCConfig{})
	if err != nil {
		t.Fatal(err)
	}
	mw.EnableLocalAuth(issuer)
	st := memory.New()
	t.Cleanup(func() { _ = st.Close() })
	s := &Server{
		router: gin.New(), handler: handler.New(st, nil, nil), config: &config.Config{},
		oidcMW: mw, localAuth: handler.NewLocalAuthHandler(st.Users, issuer, false),
	}
	s.registerRoutes()
	t.Cleanup(s.localAuthRateLimiter.Close)
	tokenFor := func(role string) string {
		t.Helper()
		token, _, err := issuer.Issue(role, role+"@fixture.invalid", role, role)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	viewer, operator := tokenFor("viewer"), tokenFor("operator")

	registered := make(map[string]bool)
	ids := make(map[string]string)
	pathParam := regexp.MustCompile(`:(\w+)`)
	for _, route := range s.router.Routes() {
		if !strings.HasPrefix(route.Path, "/api/v1/") {
			continue
		}
		path := pathParam.ReplaceAllString(route.Path, "{$1}")
		key := route.Method + " " + path
		registered[key] = true
		t.Run(key, func(t *testing.T) {
			item := doc.Paths[path]
			op, ok := item.Methods[strings.ToLower(route.Method)]
			if !ok {
				t.Fatalf("undocumented route %s", key)
			}
			if op.Summary == "" || len(op.Responses) == 0 {
				t.Error("missing summary or responses")
			}
			// An unquoted comma in a YAML flow mapping can silently turn
			// a description into several invalid response fields.
			for status, response := range op.Responses {
				for field := range response {
					switch field {
					case "$ref", "description", "headers", "content", "links":
					default:
						if !strings.HasPrefix(field, "x-") {
							t.Errorf("response %s: unknown field %q", status, field)
						}
					}
				}
			}
			if op.ID != "" {
				if other, used := ids[op.ID]; used {
					t.Errorf("operationId %s already used by %s", op.ID, other)
				}
				ids[op.ID] = key
			}
			params := make(map[string]bool)
			for _, p := range append(item.Parameters, op.Parameters...) {
				if p.Ref != "" {
					ref := p.Ref
					p, ok = doc.Components.Parameters[strings.TrimPrefix(ref, "#/components/parameters/")]
					if !ok {
						t.Fatalf("unknown parameter %s", ref)
					}
				}
				if p.In == "path" {
					if !p.Required || !strings.Contains(path, "{"+p.Name+"}") {
						t.Errorf("invalid path parameter %q", p.Name)
					}
					params[p.Name] = true
				}
			}
			for _, m := range pathParam.FindAllStringSubmatch(route.Path, -1) {
				if !params[m[1]] {
					t.Errorf("missing path parameter %s", m[1])
				}
			}
			switch key {
			case "GET /api/v1/auth/methods", "POST /api/v1/auth/local/signup", "POST /api/v1/auth/local/signin":
				if op.Security == nil || len(op.Security) != 0 {
					t.Error("public operation must specify security: []")
				}
				return
			}
			if op.Security != nil && (len(op.Security) != 1 || op.Security[0]["bearerAuth"] == nil) {
				t.Fatal("protected operation must require bearerAuth")
			}
			check := func(token string, want int) {
				t.Helper()
				req := httptest.NewRequest(route.Method, pathParam.ReplaceAllString(route.Path, "fixture"), nil)
				if token != "" {
					req.Header.Set("Authorization", "Bearer "+token)
				}
				rec := httptest.NewRecorder()
				s.router.ServeHTTP(rec, req)
				if rec.Code != want {
					t.Errorf("got status %d, want %d", rec.Code, want)
				}
			}
			check("", http.StatusUnauthorized)
			if op.Role != "" {
				check(viewer, http.StatusForbidden)
			}
			if op.Role == "admin" || op.Role == "approver" {
				check(operator, http.StatusForbidden)
			}
		})
	}
	for path, item := range doc.Paths {
		if !strings.HasPrefix(path, "/api/v1/") {
			continue
		}
		for method := range item.Methods {
			key := strings.ToUpper(method) + " " + path
			if !registered[key] {
				t.Errorf("documented operation has no route: %s", key)
			}
		}
	}
}

// Resolve local component references without following links recursively.
// Traversing the document once also works for self-referential schemas.
func checkOpenAPIRefs(t *testing.T, raw []byte) {
	t.Helper()
	var root map[string]any
	if err := yaml.Unmarshal(raw, &root); err != nil {
		t.Fatal(err)
	}
	var visit func(any)
	visit = func(v any) {
		switch node := v.(type) {
		case map[string]any:
			for k, child := range node {
				if k == "$ref" {
					ref, ok := child.(string)
					if !ok || !strings.HasPrefix(ref, "#/components/") {
						t.Errorf("expected local component reference, got %v", child)
						continue
					}
					var target any = root
					for _, name := range strings.Split(strings.TrimPrefix(ref, "#/"), "/") {
						object, _ := target.(map[string]any)
						target, ok = object[name]
						if !ok {
							t.Errorf("unresolved OpenAPI reference %s", ref)
							break
						}
					}
				}
				visit(child)
			}
		case []any:
			for _, item := range node {
				visit(item)
			}
		}
	}
	visit(root)
}
