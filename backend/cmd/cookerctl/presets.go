package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"strings"
	"text/tabwriter"
)

func cmdPipelinesPresets(ctx context.Context, cfg globalConfig, args []string, stdout, stderr io.Writer) int {
	if len(args) != 0 {
		fmt.Fprintln(stderr, "usage: cookerctl pipelines presets")
		return 2
	}
	if !requireToken(cfg, stderr) {
		return 1
	}
	presets, err := newClient(cfg.server, cfg.token).ListPresets(ctx)
	if err != nil {
		return reportError(stderr, err)
	}
	if cfg.json {
		return printJSON(stdout, stderr, presets)
	}
	if len(presets) == 0 {
		fmt.Fprintln(stdout, "No pipeline presets available.")
		return 0
	}
	tw := tabwriter.NewWriter(stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tNAME\tCATEGORY\tDESCRIPTION")
	for _, p := range presets {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", p.ID, p.Name, p.Category, p.Description)
	}
	return flushErr(tw, stderr)
}

func cmdPipelinesPreset(ctx context.Context, cfg globalConfig, args []string, stdout, stderr io.Writer) int {
	if len(args) != 1 || !validPresetID(args[0]) {
		fmt.Fprintln(stderr, "usage: cookerctl pipelines preset <id>")
		return 2
	}
	if !requireToken(cfg, stderr) {
		return 1
	}
	preset, err := newClient(cfg.server, cfg.token).GetPreset(ctx, args[0])
	if err != nil {
		return reportError(stderr, err)
	}
	if cfg.json {
		return printJSON(stdout, stderr, preset)
	}
	fmt.Fprintf(stdout, "%s (%s)\n", preset.Name, preset.ID)
	if preset.Description != "" {
		fmt.Fprintln(stdout, preset.Description)
	}
	return printJSON(stdout, stderr, preset.Schema)
}

func cmdPipelinesFromPreset(ctx context.Context, cfg globalConfig, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("pipelines from-preset", flag.ContinueOnError)
	fs.SetOutput(stderr)
	name := fs.String("name", "", "name of the new pipeline (required)")
	description := fs.String("description", "", "override the preset description")
	pos, err := parseInterspersed(fs, args)
	if err != nil {
		return 2
	}
	if len(pos) != 1 || !validPresetID(pos[0]) || strings.TrimSpace(*name) == "" {
		fmt.Fprintln(stderr, "usage: cookerctl pipelines from-preset <id> --name NAME [--description TEXT]")
		return 2
	}
	if !requireToken(cfg, stderr) {
		return 1
	}
	result, err := newClient(cfg.server, cfg.token).CreateFromPreset(ctx, pos[0], createFromPresetRequest{
		Name:        *name,
		Description: *description,
	})
	if err != nil {
		return reportError(stderr, err)
	}
	if cfg.json {
		return printJSON(stdout, stderr, result)
	}
	fmt.Fprintf(stdout, "Created pipeline %q from preset %q\nID: %s\n", result.Pipeline.Name, result.TemplateID, result.Pipeline.ID)
	return 0
}

func validPresetID(id string) bool {
	return strings.TrimSpace(id) != "" && id != "." && id != ".." && !strings.ContainsAny(id, "/\\")
}
