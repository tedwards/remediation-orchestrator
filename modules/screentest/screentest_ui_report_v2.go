// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package screentest

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	v1 "github.com/dsx-ai-factory/remediation-orchestrator/modules/screentest/results/parser/v1"
	v2 "github.com/dsx-ai-factory/remediation-orchestrator/modules/screentest/results/parser/v2"
	"github.com/dsx-ai-factory/remediation-orchestrator/sdk/htmlutil"
	"github.com/dsx-ai-factory/remediation-orchestrator/sdk/router"
)

// handleScreenTestReportBySchema serves the report for one execution. The legacy
// report reads workflow-wide data, so it can show only the latest run.
func (m *Module) handleScreenTestReportBySchema(w http.ResponseWriter, r *http.Request) {
	if m.resultsStore == nil {
		htmlutil.WriteServiceUnavailable(w, r, "Results store not configured")
		return
	}
	ctx := r.Context()
	workflowID := r.PathValue("workflowID")
	runID := r.URL.Query().Get("runID")
	if runID != "" && strings.TrimSpace(runID) == "" {
		http.Error(w, "runID is required", http.StatusBadRequest)
		return
	}
	scoped := router.RequestWithTenantQuery(r)
	if runID != "" && scoped.URL.RawQuery != r.URL.RawQuery {
		http.Redirect(w, r, scoped.URL.RequestURI(), http.StatusTemporaryRedirect)
		return
	}
	latest, err := GetLatestScreenTestRun(ctx, m.pool, workflowID)
	run := latest
	if err == nil && runID != "" && runID != latest.RunID {
		run, err = m.screenTestRunInWorkflow(ctx, workflowID, runID)
	}
	if errors.Is(err, ErrNotFound) || errors.Is(err, pgx.ErrNoRows) {
		htmlutil.WriteNotFound(w, r, "Screen test execution not found")
		return
	}
	if err != nil {
		m.logger.ErrorContext(ctx, "failed to route screen test report", "error", err, "workflow_id", workflowID, "run_id", runID)
		htmlutil.WriteInternalServerError(w, r, "Failed to read screen test execution")
		return
	}
	major, err := m.reportSchemaMajor(ctx, run)
	if err != nil {
		m.logger.ErrorContext(ctx, "failed to read screen test report schema", "error", err, "workflow_id", workflowID, "run_id", runID)
		htmlutil.WriteInternalServerError(w, r, "Failed to read screen test execution")
		return
	}
	switch {
	case major < 0:
		http.Error(w, "The results stored for this execution use an unsupported or mixed schema version, so no report can show them.", http.StatusUnprocessableEntity)
	case major == 1 && run.RunID != latest.RunID:
		http.Error(w, "This execution stored version 1 results. The legacy report shows only a workflow's latest run, so it cannot show this one. Open the report without runID for the latest run.", http.StatusUnprocessableEntity)
	case major == 1:
		m.handleScreenTestReport(w, r)
	default:
		// Pin the run and tenant before the page loads, so every read and
		// copied link identifies this execution.
		target := *scoped.URL
		query := target.Query()
		query.Set("runID", run.RunID)
		target.RawQuery = query.Encode()
		if target.RawQuery != r.URL.Query().Encode() {
			http.Redirect(w, r, target.RequestURI(), http.StatusTemporaryRedirect)
			return
		}
		m.renderScreenTestReportV2(w, r, run)
	}
}

// reportSchemaMajor is the schema major shared by an execution's stored
// summaries: 0 with none stored, and -1 for unsupported versions or mixed
// majors.
func (m *Module) reportSchemaMajor(ctx context.Context, run *ScreenTestRun) (int, error) {
	summaries, err := m.resultsStore.GetSummariesForExecution(ctx, run.WorkflowID, run.RunID)
	if err != nil {
		return 0, err
	}
	major := 0
	for _, summary := range summaries {
		next := 0
		switch summary.SchemaVersion {
		case v1.SchemaVersion100, v1.SchemaVersion101, v1.SchemaVersion102:
			next = 1
		case v2.SchemaVersion200, v2.SchemaVersion210:
			next = 2
		}
		if next == 0 || (major != 0 && next != major) {
			m.logger.WarnContext(ctx, "unsupported report schema", "workflow_id", run.WorkflowID, "run_id", run.RunID, "summary_id", summary.ID, "child_run_id", summary.RunID, "schema_version", summary.SchemaVersion)
			return -1, nil
		}
		major = next
	}
	return major, nil
}

func (m *Module) renderScreenTestReportV2(w http.ResponseWriter, r *http.Request, run *ScreenTestRun) {
	page := htmlutil.MapPage{
		"Title":      "Screen Test Report",
		"Bootstrap":  map[string]string{"workflow_id": run.WorkflowID, "run_id": run.RunID},
		"WorkflowID": run.WorkflowID,
		"RunID":      run.RunID,
		"Links":      m.externalLinks(),
	}
	if run.StartedAt != nil {
		page["StartTime"] = run.StartedAt.UnixMilli()
	}
	if run.CompletedAt != nil {
		page["EndTime"] = run.CompletedAt.UnixMilli()
	}
	htmlutil.RenderTemplate(r.Context(), templateFS, "templates/screen_test_report_v2.html", w, page)
}
