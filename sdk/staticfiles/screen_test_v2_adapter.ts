// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import type {
    RawTest,
    ResultRow,
    SummaryState,
    LoadedSummary,
    ResultsDocument,
    V2Analysis,
    TestRecord,
    V2Group,
    V2Overview,
    V2Phase,
    V2Summary,
} from './screen_test_v2_types'
import type { ReportView } from './screen_test_v2_state'

export type Verdict = {
    status: 'success' | 'danger' | 'unknown'
    text: string
}

// A group without hostnames, or a summary without a group, makes the hosts a
// floor.
export function participants(
    groups: V2Group[],
    summaries: V2Summary[]
): {
    hosts: string[]
    partial: boolean
} {
    return {
        hosts: [
            ...new Set(
                groups.flatMap((group) => {
                    return group.hostnames
                })
            ),
        ],
        partial:
            groups.some((group) => {
                return !group.hostnames.length
            }) ||
            summaries.some((summary) => {
                return summary.group_key === null
            }),
    }
}

export function reportVerdict(
    summaryCount: number,
    loaded: number,
    loading: number,
    recordedAttention: boolean,
    hasEffectiveAttention: boolean
): Verdict {
    if (summaryCount === 0)
        return { status: 'unknown', text: 'NO RESULTS RECORDED' }
    if (hasEffectiveAttention || recordedAttention)
        return { status: 'danger', text: 'FAILED' }
    if (loaded === summaryCount)
        return { status: 'success', text: 'ALL PASSED' }
    if (loading > 0) return { status: 'unknown', text: 'LOADING RESULTS' }
    return { status: 'unknown', text: 'RESULTS NOT LOADED' }
}

// A summary is loading until its read settles. The page requests every summary
// when it mounts.
function isLoading(state: SummaryState | undefined): boolean {
    return state === undefined || state.kind === 'loading'
}

// Failure statuses, worst first, for classification and the failure breakdown.
export const FAILED_STATUSES: readonly string[] = [
    'FAIL',
    'ERROR',
    'TIMEOUT',
    'ABORTED',
]

// Every value except PASS and SKIPPED needs attention, so a status this page
// does not know is never hidden.
export function needsAttention(status: string): boolean {
    return status !== 'PASS' && status !== 'SKIPPED'
}

// Stored analysis uses pre-order, so association must keep the same order.
function flattenTests(
    tests: RawTest[],
    path = '/results/tests',
    ancestors: readonly string[] = []
): { path: string; ancestors: readonly string[]; test: RawTest }[] {
    return tests.flatMap((test, i) => {
        const own = { path: `${path}/${i}`, ancestors, test }
        return [
            own,
            ...flattenTests(test.subtests ?? [], `${own.path}/subtests`, [
                ...ancestors,
                test.test_name,
            ]),
        ]
    })
}

export function loadedSummary(
    results: ResultsDocument,
    analysis: V2Analysis
): LoadedSummary {
    const environment = new Set(
        results.environment.hosts.map((host) => {
            return host.hostname
        })
    )
    const { tests } = results.results
    const flattened = flattenTests(tests)
    const { results: testAnalyses } = analysis
    const matched =
        testAnalyses.length === flattened.length &&
        flattened.every(({ test }, position) => {
            return test.test_name === testAnalyses[position].test_name
        })
    const records = flattened.map(
        ({ path, ancestors, test }, position): TestRecord => {
            const nodeEntries: number[] = []
            const contextEntries: number[] = []
            for (const [i, entry] of (test.per_host_results ?? []).entries())
                (environment.has(entry.hostname)
                    ? nodeEntries
                    : contextEntries
                ).push(i)
            const record = {
                summaryID: analysis.summary_id,
                path,
                ancestors,
                test,
                nodeEntries,
                contextEntries,
            }
            if (!matched)
                return { ...record, status: test.status, analysis: null }
            const testAnalysis = testAnalyses[position]
            const { stored_status, overridden } = testAnalysis
            // Stored FAILED drops the producer's precise failure status, so the
            // page keeps the producer's status.
            const status =
                overridden && stored_status === 'PASSED' ? 'PASS' : test.status
            return { ...record, status, analysis: testAnalysis }
        }
    )
    return { kind: 'loaded', results, analysis, matched, environment, records }
}

export type HeaderFacts = {
    passed: number
    total: number
    summaryCount: number
    // Null when no group recorded a hostname, so the page never claims 0.
    nodeCount: number | null
    // True when some group or summary recorded no membership, or a phase of a
    // finished execution recorded no groups, so nodeCount is a floor.
    partialNodes: boolean
    schemas: string[]
    verdict: Verdict
    recordedAttention: boolean
    attentionByStatus: [status: string, count: number][]
    // Stored attention for unloaded, unavailable or unmatched summaries.
    storedAttention: number
    overriddenCount: number
    loaded: number
    unavailable: number
    failedPhases: number
}

export function headerFacts(
    overview: V2Overview,
    states: ReadonlyMap<number, SummaryState>
): HeaderFacts {
    const counts = new Map<string, number>()
    const { passed, total } = summaryFacts(overview.sources)
    const facts = {
        passed,
        total,
        storedAttention: 0,
        overriddenCount: 0,
        loaded: 0,
        unavailable: 0,
    }
    let recordedAttention = false
    let loading = 0
    const schemas = new Set<string>()
    for (const summary of overview.sources) {
        recordedAttention ||= hasStoredAttention(summary)
        schemas.add(summary.schema_version)
        const state = states.get(summary.summary_id)
        if (state?.kind !== 'loaded' || !state.matched) {
            facts.storedAttention += summary.flagged_results.length
            if (isLoading(state)) loading++
            else facts.unavailable++
            continue
        }
        facts.loaded++
        for (const { status, analysis } of state.records) {
            if (analysis?.overridden) facts.overriddenCount++
            if (needsAttention(status))
                counts.set(status, (counts.get(status) ?? 0) + 1)
        }
    }
    const attentionByStatus = [...counts].sort(([a], [b]) => {
        const order = statusRank(a) - statusRank(b)
        if (order !== 0) return order
        if (a < b) return -1
        return a > b ? 1 : 0
    })
    const summaryCount = overview.sources.length
    const verdict = reportVerdict(
        summaryCount,
        facts.loaded,
        loading,
        recordedAttention,
        attentionByStatus.length > 0
    )
    const members = participants(
        overview.phases.flatMap((phase) => {
            return phase.groups
        }),
        overview.sources
    )
    const pending = ['NOT_STARTED', 'RUNNING'].includes(overview.status)
    const failedPhases = phaseCards(overview).filter(({ phase, summaries }) => {
        return phase && phaseVerdict(summaries, states).status === 'danger'
    }).length
    return {
        ...facts,
        recordedAttention,
        summaryCount,
        nodeCount: members.hosts.length || null,
        partialNodes:
            members.partial ||
            (!pending &&
                overview.phases.some((phase) => {
                    return phase.groups.length === 0
                })),
        schemas: [...schemas].sort(),
        verdict,
        attentionByStatus,
        failedPhases,
    }
}

export function countLabel(count: number, noun: string): string {
    return `${count} ${window.maestro.pluralize(noun, count)}`
}

export function statusTone(
    status: string
): 'finished' | 'failed' | 'ignored' | 'unknown' {
    if (status === 'PASS') return 'finished'
    if (status === 'SKIPPED') return 'ignored'
    return FAILED_STATUSES.includes(status) ? 'failed' : 'unknown'
}

// The failed statuses in order, then any other recorded value.
function statusRank(status: string): number {
    const failed = FAILED_STATUSES.indexOf(status)
    return failed < 0 ? FAILED_STATUSES.length : failed
}

function hasStoredAttention(summary: V2Summary): boolean {
    return !summary.overall_passed || summary.flagged_results.length > 0
}

export type PhaseCardData = { phase: V2Phase | null; summaries: V2Summary[] }

// Stored test counts and the sorted distinct test types.
export function summaryFacts(summaries: V2Summary[]): {
    passed: number
    total: number
    types: string[]
} {
    const facts = { passed: 0, total: 0 }
    const types = new Set<string>()
    for (const summary of summaries) {
        facts.passed += summary.passed_tests
        facts.total += summary.total_tests
        types.add(summary.test_type)
    }
    return { ...facts, types: [...types].sort() }
}

export function phaseCards(overview: V2Overview): PhaseCardData[] {
    const cards: PhaseCardData[] = overview.phases.map((phase) => {
        const summaries = overview.sources.filter((summary) => {
            return summary.phase_key === phase.key
        })
        return { phase, summaries }
    })
    const unassigned = overview.sources.filter((summary) => {
        return summary.phase_key === null
    })
    if (unassigned.length) cards.push({ phase: null, summaries: unassigned })
    return cards
}

// A summary whose analysis does not match its document counts as not loaded.
function matchedRecords(state: SummaryState | undefined): TestRecord[] | null {
    return state?.kind === 'loaded' && state.matched ? state.records : null
}

// The header verdict's rule, applied to one phase's summaries.
export function phaseVerdict(
    summaries: V2Summary[],
    states: ReadonlyMap<number, SummaryState>
): Verdict {
    let loaded = 0
    let loading = 0
    let failed = false
    for (const summary of summaries) {
        const state = states.get(summary.summary_id)
        if (isLoading(state)) loading++
        const records = matchedRecords(state)
        if (!records) continue
        loaded++
        failed ||= records.some(({ status }) => {
            return needsAttention(status)
        })
    }
    const verdict = reportVerdict(
        summaries.length,
        loaded,
        loading,
        summaries.some(hasStoredAttention),
        failed
    )
    return verdict.status === 'success'
        ? { status: 'success', text: 'PASSED' }
        : verdict
}

export type PhaseCardView = {
    id: string
    title: string
    verdict: Verdict
    participants: string | null
    members: string
    failingNodes: string
    tests: { passed: number; total: number; types: string[] } | null
}

const UNASSIGNED_ANCHOR = 'unassigned-results'

function phaseTitle(phase: V2Phase | null): string {
    if (!phase) return 'Results without a recorded phase'
    return phase.name || `Phase ${phase.number}`
}

function participantText(members: ReturnType<typeof participants>): string {
    if (!members.hosts.length) return 'Participants not recorded'
    const label = countLabel(members.hosts.length, 'phase participant')
    return members.partial ? `At least ${label}` : label
}

export function phaseCardView(
    { phase, summaries }: PhaseCardData,
    states: ReadonlyMap<number, SummaryState>
): PhaseCardView {
    const members = participants(phase?.groups ?? [], summaries)
    return {
        id: phase?.key ?? UNASSIGNED_ANCHOR,
        title: phaseTitle(phase),
        verdict: phaseVerdict(summaries, states),
        participants: phase && participantText(members),
        members: slurmNotation(members.hosts),
        failingNodes: slurmNotation(phaseFailingHosts(summaries, states)),
        tests: summaries.length > 0 ? summaryFacts(summaries) : null,
    }
}

export function resultRows(
    overview: V2Overview,
    states: ReadonlyMap<number, SummaryState>
): ResultRow[] {
    const pending = new Map<string | null, number>()
    const unavailable = new Map<string | null, number>()
    const rows = new Map<string, ResultRow>()
    for (const summary of overview.sources) {
        const state = states.get(summary.summary_id)
        if (state?.kind !== 'loaded') {
            const counts = state?.kind === 'error' ? unavailable : pending
            counts.set(
                summary.phase_key,
                (counts.get(summary.phase_key) ?? 0) + 1
            )
            continue
        }
        const environment = [...state.environment]
        for (const record of state.records) {
            const name = record.test.test_name
            const key = JSON.stringify([
                summary.phase_key,
                record.ancestors,
                name,
            ])
            const row = rows.get(key) ?? {
                key,
                phaseKey: summary.phase_key,
                name,
                ancestors: record.ancestors,
                records: [],
                members: [],
                pendingSummaries: 0,
                unavailableSummaries: 0,
            }
            const entries = record.test.per_host_results ?? []
            const nodes = record.nodeEntries.map((i) => {
                return entries[i].hostname
            })
            row.records.push(record)
            row.members.push(nodes.length ? nodes : environment)
            rows.set(key, row)
        }
    }
    return [...rows.values()].map((row) => {
        return {
            ...row,
            pendingSummaries: pending.get(row.phaseKey) ?? 0,
            unavailableSummaries: unavailable.get(row.phaseKey) ?? 0,
        }
    })
}

// Keep address and pair identifiers intact when shortening DNS labels.
export function shortHostname(label: string): string {
    if (
        label.includes('→') ||
        label.includes(':') ||
        /^\d+(?:\.\d+){3}$/.test(label)
    )
        return label
    return label.split('.')[0]
}

// Suffixes stay strings, so a value beyond Number's safe range keeps its
// recorded digits. Equal widths sort as text in numeric order.
export function slurmNotation(hosts: readonly string[]): string {
    const groups = new Map<string, { prefix: string; digits: string[] }>()
    const names: string[] = []
    for (const host of new Set(hosts.map(shortHostname))) {
        let suffix = host.length
        while (suffix > 0) {
            const digit = host[suffix - 1]
            if (digit < '0' || digit > '9') break
            suffix--
        }
        if (suffix === host.length) {
            names.push(host)
            continue
        }
        const prefix = host.slice(0, suffix)
        const digits = host.slice(suffix)
        const key = JSON.stringify([prefix, digits.length])
        const group = groups.get(key) ?? { prefix, digits: [] }
        group.digits.push(digits)
        groups.set(key, group)
    }
    for (const { prefix, digits } of groups.values()) {
        digits.sort()
        const segments: string[] = []
        let start = digits[0]
        for (let i = 1; i <= digits.length; i++) {
            if (
                i < digits.length &&
                BigInt(digits[i]) === BigInt(digits[i - 1]) + 1n
            )
                continue
            const end = digits[i - 1]
            segments.push(start === end ? start : `${start}-${end}`)
            start = digits[i]
        }
        names.push(
            digits.length > 1
                ? `${prefix}[${segments.join(',')}]`
                : `${prefix}${segments[0]}`
        )
    }
    return names.sort().join(', ')
}

// Summary-level failure signals cannot be attributed to an individual test.
// Test-derived nodes honor the effective result's override status.
export function phaseFailingHosts(
    summaries: V2Summary[],
    states: ReadonlyMap<number, SummaryState>
): string[] {
    const hosts = new Set<string>()
    for (const summary of summaries) {
        const state = states.get(summary.summary_id)
        if (state?.kind !== 'loaded') continue
        const { results, records } = state
        for (const host of results.result_summary.bad_nodes ?? [])
            hosts.add(host)
        // Unknown or unfinished run-level status is not evidence of a failing host.
        for (const entry of results.results.host_results ?? [])
            if (
                state.environment.has(entry.hostname) &&
                FAILED_STATUSES.includes(entry.status)
            )
                hosts.add(entry.hostname)
        for (const record of records)
            for (const host of failingHosts(record)) hosts.add(host)
    }
    return [...hosts]
}

// Test-level host evidence includes unexpected statuses, unlike run-level host_results.
export function failingHosts(record: TestRecord): string[] {
    if (!needsAttention(record.status)) return []
    const entries = record.test.per_host_results ?? []
    const hosts: string[] = []
    for (const i of record.nodeEntries)
        if (needsAttention(entries[i].status)) hosts.push(entries[i].hostname)
    return hosts
}

export type ResultFilters = Pick<ReportView, 'test' | 'node' | 'status'>

export type ResultRowView = {
    key: string
    name: string
    detail: string
    outcomes: { text: string; tone: ReturnType<typeof statusTone> }[]
    passed: string | null
    pending: string | null
    unavailable: string | null
    scope: { members: string; label: string }
    failing: {
        nodes: string
        nodeCount: string | null
        groupCount: string | null
        groups: { summaryID: number; membership: string; summary: string }[]
        note: string | null
    }
    selected: boolean
    actionLabel: string
    record: TestRecord
}

export type ResultsToolbarView = {
    filters: Record<keyof ResultFilters, { value: string; options: string[] }>
    showing: string | null
    failureStatuses: string
}

export type PhaseTableView = {
    rows: ResultRowView[]
    hasResults: boolean
    selectedRowKey: string | undefined
    emptyMessage: string | null
}

function recordShows(
    row: ResultRow,
    i: number,
    filters: ResultFilters
): boolean {
    return (
        (!filters.test || row.name === filters.test) &&
        (!filters.status || row.records[i].status === filters.status) &&
        (!filters.node ||
            row.members[i].some((host) => {
                return shortHostname(host) === filters.node
            }))
    )
}

export function isSelected(record: TestRecord, view: ReportView): boolean {
    return record.summaryID === view.source && record.path === view.path
}

function resultsToolbarView(
    rows: ResultRow[],
    filters: ResultFilters
): ResultsToolbarView {
    const options = {
        test: new Set(filters.test ? [filters.test] : []),
        node: new Set(filters.node ? [filters.node] : []),
        status: new Set(filters.status ? [filters.status] : []),
    }
    const memberships = new Set<readonly string[]>()
    let shown = 0
    let total = 0
    for (const row of rows) {
        options.test.add(row.name)
        for (const [i, record] of row.records.entries()) {
            options.status.add(record.status)
            memberships.add(row.members[i])
            total++
            if (recordShows(row, i, filters)) shown++
        }
    }
    for (const members of memberships)
        for (const host of members) options.node.add(shortHostname(host))
    return {
        filters: {
            test: { value: filters.test, options: [...options.test].sort() },
            node: { value: filters.node, options: [...options.node].sort() },
            status: {
                value: filters.status,
                options: [...options.status].sort(),
            },
        },
        showing:
            shown < total
                ? `Showing ${shown} of ${countLabel(total, 'result')}`
                : null,
        failureStatuses: FAILED_STATUSES.join(' / '),
    }
}

function resultRowView(row: ResultRow, view: ReportView): ResultRowView | null {
    const shown = row.records.filter((_, i) => {
        return recordShows(row, i, view)
    })
    if (!shown.length) return null
    const selected = shown.some((record) => {
        return isSelected(record, view)
    })
    const failed = row.records.filter((record) => {
        return needsAttention(record.status)
    })
    const passed = row.records.filter((record) => {
        return record.status === 'PASS'
    }).length
    const statuses = new Set(
        (failed.length ? failed : row.records).map((record) => {
            return record.status
        })
    )
    const contexts = row.records.reduce((count, record) => {
        return count + record.contextEntries.length
    }, 0)
    let detail = countLabel(row.records.length, 'summary result')
    if (contexts > 0) detail += ` · ${contexts} pair / labeled contexts`
    if (row.ancestors.length)
        detail += ` · Subtest of ${row.ancestors.join(' / ')}`
    const hosts = new Set([...new Set(row.members)].flat())
    const perHost = row.records.filter((record) => {
        return record.nodeEntries.length > 0
    }).length
    let scope = 'Not recorded'
    if (hosts.size) {
        scope = `${countLabel(hosts.size, 'node')} · shared and per-host results`
        if (perHost === row.records.length)
            scope = `${countLabel(hosts.size, 'node')} with recorded host results`
        else if (!perHost)
            scope = `${countLabel(hosts.size, 'phase participant')} · shared result`
    }
    const nodes = new Set(failed.flatMap(failingHosts))
    const shared = new Map<number, Set<string>>()
    for (const [i, record] of row.records.entries()) {
        if (!needsAttention(record.status) || failingHosts(record).length)
            continue
        const members = shared.get(record.summaryID) ?? new Set<string>()
        for (const host of row.members[i]) members.add(host)
        shared.set(record.summaryID, members)
    }
    return {
        key: row.key,
        name: row.name,
        detail,
        outcomes: [...statuses].map((status) => {
            return { text: status, tone: statusTone(status) }
        }),
        passed:
            row.records.length > 1
                ? `${passed} / ${row.records.length} passed`
                : null,
        pending: row.pendingSummaries
            ? `${countLabel(row.pendingSummaries, 'summary')} loading`
            : null,
        unavailable: row.unavailableSummaries
            ? `${countLabel(row.unavailableSummaries, 'summary')} unavailable`
            : null,
        scope: { members: slurmNotation([...hosts]), label: scope },
        failing: {
            nodes: slurmNotation([...nodes]),
            nodeCount: nodes.size
                ? countLabel(nodes.size, 'failing node')
                : null,
            groupCount: shared.size
                ? countLabel(shared.size, 'failing group')
                : null,
            groups: [...shared].map(([summaryID, members]) => {
                return {
                    summaryID,
                    membership: members.size
                        ? slurmNotation([...members])
                        : 'membership not recorded',
                    summary: ` · summary #${summaryID}`,
                }
            }),
            note: shared.size ? 'Host attribution unavailable' : null,
        },
        selected,
        actionLabel: `Select ${[...row.ancestors, row.name].join(' / ')} results`,
        record:
            shown.find((record) => {
                return needsAttention(record.status)
            }) ?? shown[0],
    }
}

export function reportResultsView(
    overview: V2Overview,
    states: ReadonlyMap<number, SummaryState>,
    view: ReportView
): {
    toolbar: ResultsToolbarView
    phases: { card: PhaseCardView; table: PhaseTableView }[]
    selectionExcluded: boolean
} {
    const rows = resultRows(overview, states)
    const rowsByPhase = new Map<string, ResultRow[]>()
    for (const row of rows) {
        const key = row.phaseKey ?? UNASSIGNED_ANCHOR
        const phaseRows = rowsByPhase.get(key) ?? []
        phaseRows.push(row)
        rowsByPhase.set(key, phaseRows)
    }
    return {
        toolbar: resultsToolbarView(rows, view),
        phases: phaseCards(overview).map((phase) => {
            const card = phaseCardView(phase, states)
            const phaseRows = rowsByPhase.get(card.id) ?? []
            const visible = phaseRows.flatMap((row) => {
                const values = resultRowView(row, view)
                return values ? [values] : []
            })
            return {
                card,
                table: {
                    rows: visible,
                    hasResults: phaseRows.length > 0,
                    selectedRowKey: visible.find((row) => {
                        return row.selected
                    })?.key,
                    emptyMessage: visible.length
                        ? null
                        : 'No results match these filters.',
                },
            }
        }),
        selectionExcluded: rows.some((row) => {
            return row.records.some((record, i) => {
                return isSelected(record, view) && !recordShows(row, i, view)
            })
        }),
    }
}
