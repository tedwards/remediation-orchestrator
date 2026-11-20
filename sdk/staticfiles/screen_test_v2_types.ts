// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

// Types the report's modules share. Response types list only the fields the
// page reads. The browser tests against the real server catch drift.

export type ReportBootstrap = { workflow_id: string; run_id: string }

export type V2Group = { hostnames: string[] }

export type V2Phase = {
    // An htmlutil.AnchorID, so it is also the phase card's id.
    key: string
    name: string
    number: number
    groups: V2Group[]
}

export type V2Summary = {
    summary_id: number
    name: string
    updated_at: string
    phase_key: string | null
    test_type: string
    schema_version: string
    overall_passed: boolean
    // Stored effective counts, subtests included as the writer counts them.
    total_tests: number
    passed_tests: number
    // Null when the summary's node group is unknown, so its hosts are missing.
    group_key: string | null
    flagged_results: { position: number; test_name: string }[]
}

export type V2Overview = {
    workflow_id: string
    run_id: string
    status: string
    started_at: string | null
    configuration: V2Configuration
    warnings: string[]
    phases: V2Phase[]
    sources: V2Summary[]
    artifacts: V2Artifact[]
    categories: V2Category[]
}

// Only the fields the report displays. Other native options stay as recorded.
export type V2Configuration = {
    script_name: string
    entrypoint_name: string
    max_parallel_tests: number
    node_selection: {
        slurm_reservation: string
        explicit_nodes: string[] | null
    } | null
    tags: string[] | null
}

export type V2Artifact = {
    artifact_id: number
    summary_id: number
    name: string
    downloadable: boolean
}

export type RawMetric = {
    name: string
    value: number | boolean | string
    unit?: string
    actual_vs_expected?: number
    pass_criteria?: {
        expected?: number
        tolerance?: number
        tolerance_type?: string
        min?: number
        max?: number
        [key: string]: unknown
    }
}

export type RawTest = {
    start_time?: string
    end_time?: string
    test_name: string
    // Statuses stay strings so unknown producer values can still be shown.
    status: string
    subtests?: RawTest[]
    per_host_results?: RawHostEntry[]
    metrics?: RawMetric[]
    message?: string
    error?: { message?: string }
    // Rendered as recorded.
    tags?: unknown
}

export type RawHostEntry = {
    metrics?: RawMetric[]
    hostname: string
    status: string
    message?: string
}

export type ResultsDocument = {
    timestamp: string
    environment: { hosts: { hostname: string }[] }
    result_summary: { overall_status: string; bad_nodes?: string[] }
    results: { tests: RawTest[]; host_results?: RawHostEntry[] }
    producer?: { name: string; version: string }
}

export type V2Category = { value: string; label: string }

export type V2Finding = {
    // prism_category is what PRISM recorded. category is the effective
    // category: the operator's when one is recorded, otherwise PRISM's.
    prism_category: string
    operator_category: string | null
    can_confirm: boolean
    can_edit: boolean
    failure_id: number
    test_step: string | null
    category: string
    classifier_source: string | null
    classification_state: string | null
    description: string | null
    normalized_reason: string | null
    likely_root_cause: string | null
}

export type V2Recommendation = {
    status: string
    recommendation: string | null
    summary_text: string | null
    status_reason: string | null
}

export type V2TestAnalysis = {
    metric_outcomes: (boolean | null)[]
    test_name: string
    stored_status: string
    overridden: boolean
    findings: V2Finding[]
}

export type V2Analysis = {
    summary_id: number
    updated_at: string
    results: V2TestAnalysis[]
    recommendation: V2Recommendation | null
    trace_url: string | null
}

// Native finding data stays intact beside its inferred scope.
export type FindingView = {
    finding: V2Finding
    scopePath: string | null
}

export type TestRecord = {
    summaryID: number
    updated: string
    path: string
    parentName: string | null
    test: RawTest
    // Only entries whose hostname is in this document's environment are nodes.
    nodeEntries: number[]
    contextEntries: number[]
    // PASS after a false-positive override, else the producer's status.
    status: string
    // The stored analysis. Null in an unmatched summary.
    analysis: V2TestAnalysis | null
    findings: FindingView[]
}

export type ResultRow = {
    key: string
    phaseKey: string | null
    name: string
    parentName: string | null
    records: TestRecord[]
    members: (readonly string[])[]
    pendingSummaries: number
    unavailableSummaries: number
}

export type SummaryState =
    | { kind: 'loading' }
    | { kind: 'error'; message: string; action: 'retry' | 'reload' | null }
    | {
          kind: 'loaded'
          results: ResultsDocument
          analysis: V2Analysis
          matched: boolean
          records: TestRecord[]
          environment: ReadonlySet<string>
      }

export type LoadedSummary = Extract<SummaryState, { kind: 'loaded' }>

// A stored item comes from the overview while its summary is not loaded. A
// loaded item is matched to stored results, or comes from an unmatched
// document.
export type AttentionItem =
    | {
          provenance: 'stored'
          summary: V2Summary
          position: number
          test_name: string
          available: boolean
      }
    | {
          provenance: 'matched' | 'document'
          summary: V2Summary
          record: TestRecord
      }

// One per-host entry of a result, identified by its document pointer, because
// labels repeat inside one test.
export type NodeChoice = {
    record: TestRecord
    scopePath: string
    entry: RawHostEntry
    kind: 'node' | 'pair' | 'context'
}
