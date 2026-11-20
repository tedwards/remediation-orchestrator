// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useCallback } from 'react'
import { TextFilter } from './components/TextFilter'
import { DataTable } from './components/table/DataTable'
import type { Column } from './components/table/DataTable'
import { statusTone } from './screen_test_v2_adapter'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type { NodeChoice, RawMetric, TestRecord } from './screen_test_v2_types'

type MetricRow = {
    metric: RawMetric
    // Rows are keyed by pointer, because a test can repeat a metric name.
    pointer: string
    scope: string
    // The parser's stored assessment. null means none was recorded.
    outcome: boolean | null
}

// Containment keeps native max-content grid rows from sizing to long values.
const wrap = {
    overflowWrap: 'anywhere',
    whiteSpace: 'normal',
    display: 'block',
    contain: 'inline-size',
    width: '100%',
} as const

// Outcomes are read from the parser's assessments and never computed here.
function metricRows(
    record: TestRecord,
    choice: NodeChoice | undefined
): MetricRow[] {
    const outcomes = record.analysis?.metric_outcomes ?? []
    const metrics = record.test.metrics ?? []
    // Ingestion stores whole-test metrics, then each per-host entry's metrics.
    let offset = metrics.length
    if (choice)
        for (const entry of record.test.per_host_results ?? []) {
            if (entry === choice.entry) break
            offset += entry.metrics?.length ?? 0
        }
    const owned = (choice?.entry.metrics ?? []).map((metric, i) => {
        return {
            metric,
            pointer: `${choice?.scopePath}/metrics/${i}`,
            scope: choice?.entry.hostname ?? '',
            outcome: outcomes[offset + i] ?? null,
        }
    })
    const whole = metrics.map((metric, i) => {
        return {
            metric,
            pointer: `${record.path}/metrics/${i}`,
            scope: 'Whole result',
            outcome: outcomes[i] ?? null,
        }
    })
    return [...owned, ...whole]
}

function measuredText(metric: RawMetric): string {
    const value = metric.value === '' ? 'Empty text' : String(metric.value)
    return metric.unit ? `${value} ${metric.unit}` : value
}

// Render unmodeled criteria under their recorded names. Keep value distinct
// from expected.
function criteriaParts(metric: RawMetric): string[] {
    const criteria: Partial<NonNullable<RawMetric['pass_criteria']>> =
        metric.pass_criteria ?? {}
    const { min, max, expected, tolerance, ...extra } = criteria
    const kind = tolerance === undefined ? undefined : extra.tolerance_type
    if (kind !== undefined) delete extra.tolerance_type
    return [
        min === undefined ? '' : `min ${min}`,
        max === undefined ? '' : `max ${max}`,
        expected === undefined ? '' : `reference ${expected}`,
        tolerance === undefined
            ? ''
            : `tolerance ${tolerance}${kind === undefined ? '' : ` (${kind})`}`,
        ...Object.entries(extra).map(([key, value]) => {
            return `${key} ${JSON.stringify(value)}`
        }),
    ].filter(Boolean)
}

function MetricOutcome({ outcome }: { outcome: boolean | null }) {
    if (outcome === null)
        return <span nve-text="body sm muted">Not assessed</span>
    const label = outcome ? 'PASS' : 'FAIL'
    return <nve-badge status={statusTone(label)}>{label}</nve-badge>
}

const COLUMNS: Column<MetricRow>[] = [
    {
        id: 'name',
        header: 'Metric',
        render: function renderName(row) {
            return <span style={wrap}>{row.metric.name}</span>
        },
    },
    {
        id: 'scope',
        header: 'Scope',
        render: function renderScope(row) {
            return <span style={wrap}>{row.scope}</span>
        },
    },
    {
        id: 'measured',
        header: 'Measured',
        render: function renderMeasured(row) {
            const measured = measuredText(row.metric)
            return (
                <span nve-layout="row gap:xs align:vertical-center align:wrap">
                    <strong style={wrap}>{measured}</strong>
                    <MetricOutcome outcome={row.outcome} />
                </span>
            )
        },
    },
    {
        id: 'criteria',
        header: 'Criteria',
        render: function renderCriteria(row) {
            const criteria =
                criteriaParts(row.metric).join(' · ') || 'Not recorded'
            return <span style={wrap}>{criteria}</span>
        },
    },
    {
        id: 'delta',
        header: 'Delta',
        render: function renderDelta(row) {
            const delta = row.metric.actual_vs_expected ?? 'Not recorded'
            return <span style={wrap}>{delta}</span>
        },
    },
]

function MetricModes({
    total,
    criteria,
    mode,
    update,
}: {
    total: number
    criteria: number
    mode: ReportView['metric_mode']
    update: UpdateView
}) {
    return (
        <div
            nve-layout="row gap:sm align:wrap align:right align:vertical-center"
            style={{ flexGrow: 1 }}
        >
            <nve-button
                size="sm"
                container="inline"
                data-testid="report-metric-mode"
                pressed={mode === 'all'}
                onClick={function chooseMode() {
                    update({ metric_mode: 'all', metric_page: 1 })
                }}
            >
                All metrics · {total}
            </nve-button>
            {criteria > 0 && (
                <nve-button
                    size="sm"
                    container="inline"
                    data-testid="report-metric-mode"
                    pressed={mode === 'criteria'}
                    onClick={function chooseMode() {
                        update({
                            metric_mode: 'criteria',
                            metric_page: 1,
                        })
                    }}
                >
                    With recorded criteria · {criteria}
                </nve-button>
            )}
        </div>
    )
}

function MetricsToolbar({
    total,
    shown,
    criteria,
    mode,
    query,
    onSearch,
    update,
}: {
    total: number
    shown: number
    criteria: number
    mode: ReportView['metric_mode']
    query: string
    onSearch: (value: string) => void
    update: UpdateView
}) {
    return (
        <>
            <div nve-layout="row gap:sm align:space-between align:wrap">
                <h4 id="report-metrics-heading" nve-text="heading xs">
                    Metric evidence
                </h4>
                {total > 0 && (
                    <span
                        nve-text="body sm muted"
                        data-testid="report-metrics-count"
                    >
                        {shown} / {total} recorded
                    </span>
                )}
            </div>
            {total > 0 && (
                <div nve-layout="row gap:sm align:wrap align:vertical-center">
                    <TextFilter
                        label="Find a metric"
                        testId="report-metric-search"
                        value={query}
                        onValueChange={onSearch}
                        placeholder="Metric name or scope"
                    />
                    <MetricModes
                        total={total}
                        criteria={criteria}
                        mode={mode}
                        update={update}
                    />
                </div>
            )}
        </>
    )
}

export function ReportMetrics({
    record,
    choice,
    view,
    update,
}: {
    record: TestRecord
    choice: NodeChoice | undefined
    view: ReportView
    update: UpdateView
}) {
    const changePage = useCallback(
        function changeMetricPage(page: number) {
            update({ metric_page: page })
        },
        [update]
    )
    const changeSize = useCallback(
        function changeMetricSize(size: number) {
            update({ metric_size: size, metric_page: 1 })
        },
        [update]
    )
    // A search edit replaces the history entry, so Back skips keystrokes.
    const search = useCallback(
        function searchMetrics(query: string) {
            update({ metric_query: query, metric_page: 1 }, { replace: true })
        },
        [update]
    )
    const rows = metricRows(record, choice)
    const withCriteria = rows.filter((row) => {
        return criteriaParts(row.metric).length > 0
    })
    const mode = withCriteria.length ? view.metric_mode : 'all'
    const needle = view.metric_query.toLowerCase()
    const shown = (mode === 'criteria' ? withCriteria : rows).filter((row) => {
        return `${row.metric.name} ${row.scope}`.toLowerCase().includes(needle)
    })
    const emptyText = rows.length
        ? 'No metrics match this search.'
        : 'No metric values were recorded for this scope.'
    let content = <p nve-text="body">{emptyText}</p>
    if (shown.length)
        content = (
            <DataTable
                columns={COLUMNS}
                rows={shown}
                rowKey={function metricKey(row) {
                    return row.pointer
                }}
                testId="report-metrics"
                // A page past the end shows the last page until the
                // pager moves.
                page={view.metric_page}
                pageSize={view.metric_size}
                onPageChange={changePage}
                onPageSizeChange={changeSize}
            />
        )
    return (
        <section
            aria-labelledby="report-metrics-heading"
            nve-layout="column gap:sm"
        >
            <MetricsToolbar
                total={rows.length}
                shown={shown.length}
                criteria={withCriteria.length}
                mode={mode}
                query={view.metric_query}
                onSearch={search}
                update={update}
            />
            {content}
            {rows.length > 0 && (
                <p nve-text="body sm muted">
                    "Not assessed" means no stored assessment exists.
                </p>
            )}
        </section>
    )
}
