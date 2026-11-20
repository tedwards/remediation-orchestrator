// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useCallback } from 'react'
import { TextFilter } from './components/TextFilter'
import { DataTable } from './components/table/DataTable'
import type { Column } from './components/table/DataTable'
import { shortHostname, statusTone } from './screen_test_v2_adapter'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type {
    NodeChoice,
    RawMetric,
    RawTest,
    LoadedSummary,
    TestRecord,
} from './screen_test_v2_types'

type MetricRow = {
    metric: RawMetric
    // Rows are keyed by pointer, because a test can repeat a metric name.
    pointer: string
    scope: string
    // The parser's stored assessment. null means none was recorded.
    outcome: boolean | null
    explorer: { href: string; label: string } | null
}

// Containment keeps native max-content grid rows from sizing to long values.
const wrap = {
    overflowWrap: 'anywhere',
    whiteSpace: 'normal',
    display: 'block',
    contain: 'inline-size',
    width: '100%',
} as const

function utcDate(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10)
}

// Date.parse can roll a nonexistent day, such as February 30, into the next
// month, so the calendar date is checked first. A time without a zone would
// read as browser local time, so it must record Z or an offset.
function recordedTime(time: string): number {
    const match =
        /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.exec(
            time
        )
    if (!match) return NaN
    const [, year, month, day] = match
    const date = new Date(
        Date.UTC(Number(year), Number(month) - 1, Number(day))
    )
    return date.getUTCMonth() === Number(month) - 1 &&
        date.getUTCDate() === Number(day)
        ? Date.parse(time)
        : NaN
}

// A complete test window is used as recorded. Missing or one-sided test times
// fall back to 30 days ending on the root timestamp. An unreadable time or a
// reversed window gets no link.
function explorerDates(
    timestamp: string,
    test: RawTest
): { from: string; to: string } | null {
    const [start, end] = [test.start_time, test.end_time].map((time) => {
        return time === undefined ? undefined : recordedTime(time)
    })
    if (Number.isNaN(start) || Number.isNaN(end)) return null
    if (start !== undefined && end !== undefined)
        return end < start ? null : { from: utcDate(start), to: utcDate(end) }
    const root = recordedTime(timestamp)
    if (Number.isNaN(root)) return null
    return {
        from: utcDate(root - (30 - 1) * 86_400_000),
        to: utcDate(root),
    }
}

// The Explorer endpoint caps its node regex at 200 UTF-8 bytes and reads any
// bracket as Slurm notation, so a filter beyond either gets no link.
const MAX_NODE_FILTER_BYTES = 200

// Outcomes are read from the parser's assessments and never computed here.
function metricRows(
    summary: LoadedSummary,
    record: TestRecord,
    choice: NodeChoice | undefined
): MetricRow[] {
    const dates = explorerDates(summary.results.timestamp, record.test)
    const tenant = new URL(window.location.href).searchParams.get('tenant')
    // A whole result is one node's measurement only when it has no context
    // entries and its entries name one node, or, without entries, the summary
    // records one host.
    const entries = record.test.per_host_results ?? []
    const hosts = record.contextEntries.length
        ? new Set<string>()
        : new Set(
              record.nodeEntries.length
                  ? record.nodeEntries.map((i) => {
                        return entries[i].hostname
                    })
                  : summary.environment
          )
    const [first] = hosts
    const singleHost = hosts.size === 1 ? first : null
    function explorerLink(
        metric: RawMetric,
        host: string | null
    ): MetricRow['explorer'] {
        if (typeof metric.value !== 'number' || !host || !dates) return null
        const node = shortHostname(host).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const filter = `^${node}$`
        if (
            filter.includes('[') ||
            new TextEncoder().encode(filter).length > MAX_NODE_FILTER_BYTES
        )
            return null
        const params = new URLSearchParams()
        if (tenant) params.set('tenant', tenant)
        params.set('test_name', record.test.test_name)
        params.set('metric_name', metric.name)
        params.set('node_filter', filter)
        params.set('from', dates.from)
        params.set('to', dates.to)
        return {
            href: `/screen-test/metrics/explore?${params.toString()}`,
            label: `Explore ${metric.name} for ${record.test.test_name} · ${host} in Metric Explorer`,
        }
    }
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
            explorer: explorerLink(
                metric,
                choice?.kind === 'node' ? choice.entry.hostname : null
            ),
        }
    })
    const whole = metrics.map((metric, i) => {
        return {
            metric,
            pointer: `${record.path}/metrics/${i}`,
            scope: 'Whole result',
            outcome: outcomes[i] ?? null,
            explorer: explorerLink(metric, singleHost),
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

function MetricName({ row }: { row: MetricRow }) {
    const name = <span style={wrap}>{row.metric.name}</span>
    if (!row.explorer) return name
    return (
        <a
            href={row.explorer.href}
            aria-label={row.explorer.label}
            target="_blank"
            rel="noopener"
            nve-text="body sm link"
            nve-layout="row gap:xs align:vertical-center"
            style={{ width: '100%' }}
        >
            {name}
            <nve-icon name="arrow-angle" size="sm" aria-hidden="true" />
        </a>
    )
}

const COLUMNS: Column<MetricRow>[] = [
    {
        id: 'name',
        header: 'Metric',
        render: function renderName(row) {
            return <MetricName row={row} />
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
    summary,
    record,
    choice,
    view,
    update,
}: {
    summary: LoadedSummary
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
    const rows = metricRows(summary, record, choice)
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
