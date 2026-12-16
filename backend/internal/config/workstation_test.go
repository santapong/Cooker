package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkstationMapPrivacy(t *testing.T) {
	dir := t.TempDir()
	web := filepath.Join(dir, "web")
	if err := os.Mkdir(web, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(web, "review.json")
	if err := os.WriteFile(path, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(dir, "published")
	if err := os.Symlink(web, alias); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"review.json", path, filepath.Join(alias, "review.json")} {
		c := Config{Env: EnvProduction, LoopbackOnly: true, VercelCLITeam: "team_ops", VercelCLIProjects: []string{"prj_a"}, StaticDir: web, VercelCLIReview: file}
		if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "Vercel CLI review file") {
			t.Fatal("expected private review validation failure", err)
		}
	}
}

func TestWorkstationInventoryConfig(t *testing.T) {
	unsafe := Config{Env: EnvProduction, LoopbackOnly: true, VercelCLITeam: "team_ops", VercelCLIProjects: []string{"prj_a"}, LocalAuth: LocalAuthConfig{Enabled: true, AllowSignup: true}}
	if err := unsafe.Validate(); err == nil || !strings.Contains(err.Error(), "disable local signup") {
		t.Fatal("must forbid first-user registration with workstation inventory", err)
	}
	for _, tc := range []struct {
		loop     bool
		env      Env
		team     string
		projects []string
	}{
		{false, EnvProduction, "team_ops", []string{"prj_a"}},
		{true, EnvDev, "team_ops", []string{"prj_a"}},
		{true, EnvProduction, "team_ops", nil},
		{true, EnvProduction, "", []string{"prj_a"}},
	} {
		c := Config{LoopbackOnly: tc.loop, Env: tc.env, VercelCLITeam: tc.team, VercelCLIProjects: tc.projects}
		if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "Vercel CLI") {
			t.Fatal("CLI enabled without a private scope", tc)
		}
	}
}
