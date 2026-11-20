// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package screentest

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/neilotoole/slogt"

	"github.com/dsx-ai-factory/remediation-orchestrator/modules/screentest/results"
	"github.com/dsx-ai-factory/remediation-orchestrator/sdk/auth/rbac"
	"github.com/dsx-ai-factory/remediation-orchestrator/sdk/dbtest"
	"github.com/dsx-ai-factory/remediation-orchestrator/sdk/tenant"
)

func TestHandleScreenTestReportBySchema(t *testing.T) {
	db := dbtest.NewMaestroTestDB(t)
	prefix := uuid.NewString() + "-"
	ids := seedReportOverview(t, t.Context(), db, prefix)
	workflowID, runID := prefix+"workflow", prefix+"run"
	pendingRunID, runningRunID := prefix+"pending", prefix+"running"
	started := time.Date(2026, 10, 20, 8, 30, 0, 0, time.UTC)
	ended := started.Add(40 * time.Minute)
	completed, running := ScreenTestRunStatusCompleted, ScreenTestRunStatusRunning
	for _, id := range []string{pendingRunID, runningRunID} {
		if err := Insert(t.Context(), db, &ScreenTestRun{
			WorkflowID: workflowID, RunID: id, ScriptName: "test.star", EntrypointName: "fn",
			NodeSelection: &NodeSelectionConfig{}, MaxParallelTests: 1, CreatedAt: started.Add(-time.Minute), UpdatedAt: started,
		}); err != nil {
			t.Fatalf("record run %s: %v", id, err)
		}
	}
	if err := UpdateScreentestRun(t.Context(), db, UpdateScreentestRunArgs{
		RunID: runningRunID, Status: &running, StartedAt: &started,
	}); err != nil {
		t.Fatalf("update running run: %v", err)
	}
	if err := UpdateScreentestRun(t.Context(), db, UpdateScreentestRunArgs{
		RunID: runID, Status: &completed, StartedAt: &started, CompletedAt: &ended,
	}); err != nil {
		t.Fatalf("complete run: %v", err)
	}
	updateOne := func(t *testing.T, sql string, args pgx.NamedArgs) {
		t.Helper()
		if tag, err := db.Exec(t.Context(), sql, args); err != nil || tag.RowsAffected() != 1 {
			t.Fatalf("update fixture: rows=%d error=%v", tag.RowsAffected(), err)
		}
	}
	// Keep this execution newer than the shared fixture and in-progress runs.
	updateOne(t, `UPDATE screentest_runs SET created_at = @latest WHERE run_id = @run`, pgx.NamedArgs{"latest": started, "run": runID})
	setSchemaVersion := func(t *testing.T, version string, children ...string) {
		t.Helper()
		for _, child := range children {
			updateOne(t, `UPDATE screentest_run_summaries SET schema_version = @version WHERE id = @id`, pgx.NamedArgs{"version": version, "id": ids[child]})
		}
	}
	latest, err := GetLatestScreenTestRun(t.Context(), db, workflowID)
	if err != nil || latest.RunID != runID {
		t.Fatalf("latest fixture execution: run=%v error=%v", latest, err)
	}
	foreignContext := ctxForTenant(t, uuid.New())
	for _, fixture := range []struct {
		ctx               context.Context
		workflowID, runID string
	}{
		{foreignContext, workflowID, prefix + "foreign-latest"},
		{t.Context(), prefix + "different-workflow", prefix + "different-run"},
	} {
		run := *latest
		run.WorkflowID, run.RunID = fixture.workflowID, fixture.runID
		if err := Insert(fixture.ctx, db, &run); err != nil {
			t.Fatalf("insert owned execution fixture: %v", err)
		}
	}
	if foreignLatest, err := GetLatestScreenTestRun(foreignContext, db, workflowID); err != nil || foreignLatest.RunID != prefix+"foreign-latest" {
		t.Fatalf("foreign latest fixture: run=%v error=%v", foreignLatest, err)
	}
	temporalAction := []string{
		`<temporal-button`, `workflow-id="` + workflowID + `"`, `run-id="` + runID + `"`,
		`temporal-ui-base-path="https://temporal.test"`, `not-script-workflow`,
		fmt.Sprintf(`start-time="%d"`, started.UnixMilli()), fmt.Sprintf(`end-time="%d"`, ended.UnixMilli()),
	}

	for _, tc := range []struct {
		name, workflowID, query string
		accept                  string
		before                  func(t *testing.T)
		tenantInContext         bool
		ctx                     context.Context
		siteAdmin               bool
		cancelled               bool
		schemaReadError         bool
		missingStore            bool
		temporalBase            string
		wantStatus              int
		wantLocation            string
		wantBody, notBody       []string
	}{
		{
			name: "missing results store is unavailable", workflowID: workflowID, accept: "text/html", missingStore: true,
			wantStatus: http.StatusServiceUnavailable, wantBody: []string{"Service unavailable.", "Results store not configured"},
		},
		{name: "blank runID", workflowID: workflowID, query: "runID=%20", wantStatus: http.StatusBadRequest, wantBody: []string{"runID is required"}},
		{name: "missing runID pins latest run and tenant", workflowID: workflowID, tenantInContext: true, wantStatus: http.StatusTemporaryRedirect, wantLocation: "/screen-test/report/" + workflowID + "?runID=" + runID + "&tenant=default"},
		{
			name: "unknown runID", workflowID: workflowID, query: "runID=" + uuid.NewString(), accept: "text/html",
			wantStatus: http.StatusNotFound, wantBody: []string{"Page not found.", "Screen test execution not found"},
		},
		{name: "tenant without executions gets 404", workflowID: workflowID, query: "runID=" + runID + "&tenant=default", ctx: ctxForTenant(t, uuid.New()), wantStatus: http.StatusNotFound},
		{name: "unknown workflow", workflowID: "other-wf", query: "runID=" + runID, wantStatus: http.StatusNotFound},
		{name: "explicit run from another tenant after latest resolves", workflowID: workflowID, query: "runID=" + runID, ctx: foreignContext, wantStatus: http.StatusNotFound},
		{name: "explicit run from another workflow after latest resolves", workflowID: workflowID, query: "runID=" + prefix + "different-run&tenant=default", wantStatus: http.StatusNotFound},
		{
			name: "failed lookup is a server error", workflowID: workflowID, query: "runID=" + runID + "&tenant=default",
			accept: "text/html", cancelled: true, wantStatus: http.StatusInternalServerError,
			wantBody: []string{"Something went wrong.", "Failed to read screen test execution"}, notBody: []string{"screen-test-report-bootstrap"},
		},
		{
			name: "failed schema read is a server error", workflowID: workflowID, query: "runID=" + runID + "&tenant=default",
			accept: "text/html", schemaReadError: true, wantStatus: http.StatusInternalServerError,
			wantBody: []string{"Something went wrong.", "Failed to read screen test execution"}, notBody: []string{"screen-test-report-bootstrap"},
		},
		{
			name: "missing tenant redirects to the tenant-scoped URL before the run is read", workflowID: workflowID, query: "runID=" + runID + "&testType=SNST",
			tenantInContext: true, cancelled: true, wantStatus: http.StatusTemporaryRedirect,
			wantLocation: "/screen-test/report/" + workflowID + "?runID=" + runID + "&tenant=default&testType=SNST",
		},
		{
			name: "valid run renders the report page without the admin action", workflowID: workflowID,
			query: "runID=" + runID + "&tenant=default", temporalBase: "https://temporal.test",
			wantStatus: http.StatusOK, wantBody: []string{"screen-test-report-bootstrap"}, notBody: []string{"<temporal-button"},
		},
		{
			name: "admin gets the Temporal action for the selected execution", workflowID: workflowID,
			query: "runID=" + runID + "&tenant=default", siteAdmin: true, temporalBase: "https://temporal.test",
			wantStatus: http.StatusOK, wantBody: temporalAction,
		},
		{
			name: "admin gets no Temporal action without a Temporal URL", workflowID: workflowID,
			query: "runID=" + runID + "&tenant=default", siteAdmin: true,
			wantStatus: http.StatusOK, wantBody: []string{"screen-test-report-bootstrap"}, notBody: []string{"<temporal-button"},
		},
		{
			name: "pending run's Temporal action has no times", workflowID: workflowID,
			query: "runID=" + pendingRunID + "&tenant=default", siteAdmin: true, temporalBase: "https://temporal.test",
			wantStatus: http.StatusOK, wantBody: []string{`<temporal-button`, `run-id="` + pendingRunID + `"`},
			notBody: []string{`start-time=`, `end-time=`},
		},
		{
			name: "running run's Temporal action has a start but no end", workflowID: workflowID,
			query: "runID=" + runningRunID + "&tenant=default", siteAdmin: true, temporalBase: "https://temporal.test",
			wantStatus: http.StatusOK,
			wantBody:   []string{`<temporal-button`, `run-id="` + runningRunID + `"`, fmt.Sprintf(`start-time="%d"`, started.UnixMilli())},
			notBody:    []string{`end-time=`},
		},
		{name: "nothing stored renders the new report", workflowID: workflowID, query: "runID=" + prefix + "empty&tenant=default", wantStatus: http.StatusOK, wantBody: []string{"screen-test-report-bootstrap"}},
		{name: "2.0.0 beside 2.1.0 renders", workflowID: workflowID, query: "runID=" + runID + "&tenant=default", before: func(t *testing.T) { setSchemaVersion(t, "2.0.0", "a") }, wantStatus: http.StatusOK, wantBody: []string{"screen-test-report-bootstrap"}},
		{name: "unknown v2 minor is refused", workflowID: workflowID, query: "runID=" + runID + "&tenant=default", before: func(t *testing.T) { setSchemaVersion(t, "2.2.0", "b") }, wantStatus: http.StatusUnprocessableEntity, wantBody: []string{"unsupported or mixed schema"}},
		{name: "3.0.0 is refused", workflowID: workflowID, query: "runID=" + runID + "&tenant=default", before: func(t *testing.T) { setSchemaVersion(t, "3.0.0", "b") }, wantStatus: http.StatusUnprocessableEntity, wantBody: []string{"unsupported or mixed schema"}},
		{name: "malformed version is refused", workflowID: workflowID, query: "runID=" + runID + "&tenant=default", before: func(t *testing.T) { setSchemaVersion(t, "2.0", "b") }, wantStatus: http.StatusUnprocessableEntity, wantBody: []string{"unsupported or mixed schema"}},
		{name: "mixed majors are refused", workflowID: workflowID, query: "runID=" + runID + "&tenant=default", before: func(t *testing.T) { setSchemaVersion(t, "1.0.2", "b") }, wantStatus: http.StatusUnprocessableEntity, wantBody: []string{"unsupported or mixed schema"}},
		{name: "historical v1 run is refused and points to the latest run", workflowID: workflowID, query: "runID=" + prefix + "other&tenant=default", before: func(t *testing.T) { setSchemaVersion(t, "1.0.2", "other") }, wantStatus: http.StatusUnprocessableEntity, wantBody: []string{"only a workflow's latest run"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setSchemaVersion(t, "2.1.0", "a", "b", "other")
			if tc.before != nil {
				tc.before(t)
			}
			m := &Module{logger: slogt.New(t), pool: db, config: &ModuleConfig{}, temporalUIBaseURL: tc.temporalBase, resultsStore: results.NewStore(db, nil)}
			if tc.missingStore {
				m.resultsStore = nil
			}
			if tc.schemaReadError {
				m.resultsStore = failingReportStore{ResultsStoreProvider: m.resultsStore, executionErr: errors.New("schema read failure")}
			}
			req := httptest.NewRequest(http.MethodGet, "/screen-test/report/"+tc.workflowID+"?"+tc.query, nil)
			req.SetPathValue("workflowID", tc.workflowID)
			if tc.accept != "" {
				req.Header.Set("Accept", tc.accept)
			}
			if tc.ctx != nil {
				req = req.WithContext(tc.ctx)
			}
			if tc.tenantInContext {
				req = req.WithContext(tenant.NewContext(req.Context(), &tenant.TenantContext{TenantID: tenant.DefaultTenantID}))
			}
			if tc.siteAdmin {
				req = req.WithContext(withScopes(req.Context(), rbac.ScopeSiteAdmin))
			}
			if tc.cancelled {
				ctx, cancel := context.WithCancel(req.Context())
				cancel()
				req = req.WithContext(ctx)
			}
			w := httptest.NewRecorder()
			m.handleScreenTestReportBySchema(w, req)

			if w.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d: %s", w.Code, tc.wantStatus, w.Body.String())
			}
			if got := w.Header().Get("Location"); got != tc.wantLocation {
				t.Errorf("Location = %q, want %q", got, tc.wantLocation)
			}
			for _, want := range tc.wantBody {
				if !strings.Contains(w.Body.String(), want) {
					t.Errorf("body lacks %s", want)
				}
			}
			for _, unwanted := range tc.notBody {
				if strings.Contains(w.Body.String(), unwanted) {
					t.Errorf("body has %s", unwanted)
				}
			}
		})
	}
}
