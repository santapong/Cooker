package postgres

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestInspectCatalogStorage(t *testing.T) {
	db := migrationRehearsalDB(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := applyMigrations(ctx, db); err != nil {
		t.Fatal(err)
	}
	want, err := listMigrationFiles(".up.sql")
	if err != nil {
		t.Fatal(err)
	}
	var name, version, checksums string
	var socket bool
	if err := db.QueryRowContext(ctx, "SELECT current_database(), current_setting('server_version'), current_setting('data_checksums'), inet_server_addr() IS NULL").Scan(&name, &version, &checksums, &socket); err != nil {
		t.Fatal(err)
	}
	info, err := inspectStorage(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	if (socket && info.Transport != "unix_socket") || (!socket && info.Transport != "tcp") {
		t.Fatal("incorrect transport")
	}
	if info.Engine != "postgresql" || info.Database != name || info.Version != strings.Fields(version)[0] ||
		info.PageChecksums == nil || *info.PageChecksums != (checksums == "on") || info.AppliedMigrations != len(want) {
		t.Fatal("metadata does not describe the active test database")
	}
	cancel()
	if _, err := inspectStorage(ctx, db); err == nil {
		t.Fatal("canceled database probe reported success")
	}
}
