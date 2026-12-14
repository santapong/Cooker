package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/lib/pq"
)

// Restrict writes to a unique schema in the CI database or an owned local
// rehearsal. Never use a production connection or reset an existing schema.
func migrationRehearsalDB(t *testing.T) *sql.DB {
	t.Helper()
	dsn := os.Getenv("COOKER_INTEGRATION_DATABASE_URL")
	u, err := url.Parse(dsn)
	if err != nil || u.Scheme != "postgres" || u.User == nil {
		t.Skip("requires a disposable PostgreSQL test database")
	}
	q := u.Query()
	local := (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1") &&
		u.Path == "/cooker_test" && q.Get("host") == ""
	owned := u.Host == "" && u.User.Username() == "cooker_rehearsal" &&
		strings.HasPrefix(u.Path, "/cooker_rehearsal_") &&
		strings.HasPrefix(q.Get("host"), "/tmp/cooker-db-")
	if (!local && !owned) || q.Get("dbname") != "" || q.Get("service") != "" {
		t.Skip("requires a local CI database or an owned rehearsal socket")
	}
	admin, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	schema := fmt.Sprintf("cooker_claim_test_release_%d", time.Now().UnixNano())
	if _, err := admin.Exec("CREATE SCHEMA " + pq.QuoteIdentifier(schema)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec("DROP SCHEMA " + pq.QuoteIdentifier(schema) + " CASCADE"); err != nil {
			t.Error(err)
		}
	})
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, err := sql.Open("postgres", u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	var actual string
	if err := db.QueryRow("SELECT current_schema()").Scan(&actual); err != nil || actual != schema {
		t.Fatal("unexpected test schema", err)
	}
	return db
}

// Exercise both the refused and the permitted down path. Use only a fresh test
// schema and remove the one synthetic row after proving it survived a refusal.
func checkHistoryGuard(t *testing.T, ctx context.Context, db *sql.DB, version string) {
	t.Helper()
	cases := []struct {
		number string
		table  string
		insert string
	}{
		{"029", "stage_log_streams", `INSERT INTO stage_log_streams(run_id,stage_id) VALUES ('r','s')`},
		{"030", "trigger_rules", `INSERT INTO trigger_rules(id,version,connection_id,body) VALUES ('rule',1,'src','{}')`},
		{"030", "trigger_tag_observations", `INSERT INTO trigger_tag_observations VALUES ('github','test.invalid','source','repo','tag','object','commit',NOW())`},
		{"031", "source_connections", `INSERT INTO source_connections(id,configuration,credential) VALUES ('src','{}',decode('01','hex'))`},
		{"032", "vercel_connections", `INSERT INTO vercel_connections(id,configuration,credential) VALUES ('demo','{}',decode('02','hex'))`},
		{"033", "vercel_publications", `INSERT INTO vercel_publications(id,connection_id,connection_version,actor,status,receipt) VALUES ('pub','demo',1,'op','reviewed','{}')`},
		{"034", "schedules", `INSERT INTO schedules(id,pipeline_id,cron_expr,next_run_at,version,enabled) VALUES ('s','p','0 0 * * *',NOW(),2,false)`},
		{"034", "schedule_occurrences", `INSERT INTO schedule_occurrences VALUES ('s',NOW(),1,'p','0 0 * * *','UTC','run','job',NOW(),NOW()+interval '1 day')`},
		{"035", "notification_events", `INSERT INTO notification_events(id,event_type,payload) VALUES ('event','demo','{}')`},
		{"035", "notification_job_receipts", `INSERT INTO notification_job_receipts(job_id,disposition) VALUES ('job','retained')`},
		{"035", "notification_source_repairs", `INSERT INTO notification_source_repairs(job_id,next_capture_at) VALUES ('job',NOW())`},
		{"035", "jobs", `INSERT INTO jobs(id,kind,status) VALUES ('job','pipeline-run','succeeded')`},
		{"036", "webhook_attempts", `INSERT INTO webhook_attempts(id,provider,connection_id) VALUES ('attempt','github','src')`},
	}
	for _, c := range cases {
		if !strings.HasPrefix(version, c.number+"_") {
			continue
		}
		table := pq.QuoteIdentifier(c.table)
		if _, err := db.ExecContext(ctx, c.insert); err != nil {
			t.Fatal(c.table, err)
		}
		snapshot := func() string {
			t.Helper()
			var row string
			err := db.QueryRowContext(ctx, `SELECT to_jsonb(r)::text FROM `+table+` r
				WHERE EXISTS (SELECT 1 FROM schema_migrations WHERE version=$1)`, version).Scan(&row)
			if err != nil {
				t.Fatal(c.table, err)
			}
			return row
		}
		before := snapshot()
		err := rollbackMigration(ctx, db, version)
		var refusal *pq.Error
		if !errors.As(err, &refusal) || refusal.Code != "P0001" {
			t.Fatalf("%s must block rollback of %s: %v", c.table, version, err)
		}
		if before != snapshot() {
			t.Fatal("refused reversal modified", c.table)
		}
		if _, err := db.ExecContext(ctx, "DELETE FROM "+table); err != nil {
			t.Fatal(c.table, err)
		}
	}
}

func TestPlatformMigrations027To042(t *testing.T) {
	db := migrationRehearsalDB(t)
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	if err := applyMigrations(ctx, db); err != nil {
		t.Fatal(err)
	}
	files, err := listMigrationFiles(".up.sql")
	if err != nil || len(files) != 42 {
		t.Fatalf("check the release migration boundary: %d files, %v", len(files), err)
	}
	version := func(i int) string { return strings.TrimSuffix(files[i-1], ".up.sql") }
	exec := func(stmt string) {
		t.Helper()
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	ledger := func(n int) string {
		t.Helper()
		applied, err := loadAppliedMigrations(ctx, db)
		if err != nil || len(applied) != n {
			t.Fatalf("expected %d migrations, got %d: %v", n, len(applied), err)
		}
		for i := 1; i <= n; i++ {
			if !applied[version(i)] {
				t.Fatal("missing version", version(i))
			}
		}
		var history string
		if err := db.QueryRowContext(ctx, `SELECT jsonb_agg(to_jsonb(m) ORDER BY version)::text FROM schema_migrations m`).Scan(&history); err != nil {
			t.Fatal(err)
		}
		return history
	}
	reverse := func(checkPopulated bool) {
		t.Helper()
		for i := 42; i > 27; i-- {
			if checkPopulated {
				checkHistoryGuard(t, ctx, db, version(i))
			}
			if err := rollbackMigration(ctx, db, version(i)); err != nil {
				t.Fatal(err)
			}
			ledger(i - 1)
		}
		if err := rollbackMigration(ctx, db, version(28)); !errors.Is(err, errMigrationNotApplied) {
			t.Fatalf("second rollback returned %v", err)
		}
	}
	ledger(42)
	reverse(true)
	exec(`INSERT INTO pipelines(id,name) VALUES ('p','Release rehearsal');
		INSERT INTO pipeline_runs(id,pipeline_id,status) VALUES ('r','p','success');
		INSERT INTO jobs(id,kind,status) VALUES ('j','pipeline-run','succeeded');
		INSERT INTO registry_configs(id,name,url) VALUES ('reg','Fixture','registry.example.invalid');
		INSERT INTO notification_targets(id,name,kind,enabled) VALUES ('target','Fixture','webhook',false)`)
	old := ledger(27)

	// The second DDL statement in 033 must fail after CREATE TABLE. The runner
	// must commit through 032 and roll back both the 033 table and its marker.
	exec(`CREATE INDEX vercel_publications_history ON pipelines(id)`)
	err = applyMigrations(ctx, db)
	if err == nil || !strings.Contains(err.Error(), "033_vercel_publications.up.sql") {
		t.Fatalf("unexpected index collision result: %v", err)
	}
	ledger(32)
	var absent bool
	if err := db.QueryRowContext(ctx, `SELECT to_regclass('vercel_publications') IS NULL`).Scan(&absent); err != nil || !absent {
		t.Fatalf("033 left a partial table: %v", err)
	}
	exec(`DROP INDEX vercel_publications_history`)
	apply := func() (int64, int64) {
		t.Helper()
		if err := applyMigrations(ctx, db); err != nil {
			t.Fatal(err)
		}
		latest := ledger(42)
		if err := applyMigrations(ctx, db); err != nil || ledger(42) != latest {
			t.Fatalf("second boot changed migration timestamps: %v", err)
		}
		var reg, target int64
		if err := db.QueryRowContext(ctx, `SELECT r.version,n.version
			FROM registry_configs r, notification_targets n, pipelines p, pipeline_runs run, jobs j
			WHERE r.id='reg' AND n.id='target' AND n.enabled=false
			AND r.allowed_app_ids='[]' AND r.allowed_pipeline_ids='[]'
			AND p.id='p' AND run.id='r' AND run.pipeline_id=p.id AND run.status='success'
			AND p.source IS NULL AND run.source IS NULL AND j.id='j' AND j.status='succeeded'`).Scan(&reg, &target); err != nil {
			t.Fatal(err)
		}
		return reg, target
	}
	oldReg, oldTarget := apply()
	reverse(false)
	if ledger(27) != old {
		t.Fatal("reversal changed legacy migration timestamps")
	}
	newReg, newTarget := apply()
	if newReg <= oldReg || newTarget <= oldTarget {
		t.Fatal("reapplying a migration reused an issued generation")
	}
}
