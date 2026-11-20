// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { ReportMetricPopulationError } from './screen_test_v2_api'
import type {
    AttentionItem,
    NodeChoice,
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

function reportVerdict(
    summaryCount: number,
    loaded: number,
    recordedAttention: boolean,
    hasEffectiveAttention: boolean
): Verdict {
    if (summaryCount === 0)
        return { status: 'unknown', text: 'NO RESULTS RECORDED' }
    if (hasEffectiveAttention || (loaded === summaryCount && recordedAttention))
        return { status: 'danger', text: 'NEEDS ATTENTION' }
    if (loaded === summaryCount)
        return { status: 'success', text: 'ALL PASSED' }
    if (recordedAttention)
        return { status: 'danger', text: 'NEEDS ATTENTION (STORED)' }
    return { status: 'unknown', text: 'RESULTS NOT LOADED' }
}

export const FAILED_STATUSES: readonly string[] = [
    'FAIL',
    'ERROR',
    'TIMEOUT',
    'ABORTED',
]
const SETTLED_STATUSES = ['SKIPPED', 'PASS']

// Every value except PASS and SKIPPED needs attention, so a status this page
// does not know is never hidden.
export function needsAttention(status: string): boolean {
    return !SETTLED_STATUSES.includes(status)
}

// Stored analysis uses pre-order, so association must keep the same order.
function flattenTests(
    tests: RawTest[],
    path = '/results/tests',
    parentName: string | null = null
): { path: string; parentName: string | null; test: RawTest }[] {
    return tests.flatMap((test, i) => {
        const own = { path: `${path}/${i}`, parentName, test }
        return [
            own,
            ...flattenTests(
                test.subtests ?? [],
                `${own.path}/subtests`,
                test.test_name
            ),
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
        ({ path, parentName, test }, position): TestRecord => {
            const nodeEntries: number[] = []
            const contextEntries: number[] = []
            for (const [i, entry] of (test.per_host_results ?? []).entries())
                (environment.has(entry.hostname)
                    ? nodeEntries
                    : contextEntries
                ).push(i)
            const record = {
                summaryID: analysis.summary_id,
                updated: analysis.updated_at,
                path,
                parentName,
                test,
                nodeEntries,
                contextEntries,
            }
            if (!matched)
                return {
                    ...record,
                    status: test.status,
                    analysis: null,
                    findings: [],
                }
            const testAnalysis = testAnalyses[position]
            const scopes = new Map<string, string | null>()
            for (const [i, entry] of (test.per_host_results ?? []).entries()) {
                if (!FAILED_STATUSES.includes(entry.status)) continue
                const step = `host_${entry.hostname}`
                scopes.set(
                    step,
                    scopes.has(step) ? null : `${path}/per_host_results/${i}`
                )
            }
            const metricCount =
                (test.metrics?.length ?? 0) +
                (test.per_host_results ?? []).reduce((count, entry) => {
                    return count + (entry.metrics?.length ?? 0)
                }, 0)
            // Missing assessments remain neutral. Partial populations cannot be
            // matched to the producer's metrics.
            if (
                testAnalysis.metric_outcomes.length > 0 &&
                testAnalysis.metric_outcomes.length !== metricCount
            )
                throw new ReportMetricPopulationError()
            const { stored_status, overridden } = testAnalysis
            // Stored FAILED drops the producer's precise failure status, so the
            // page keeps the producer's status.
            const status =
                overridden && stored_status === 'PASSED' ? 'PASS' : test.status
            return {
                ...record,
                status,
                analysis: testAnalysis,
                findings: testAnalysis.findings.map((finding) => {
                    return {
                        finding,
                        scopePath: scopes.get(finding.test_step ?? '') ?? null,
                    }
                }),
            }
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
    effectiveAttention: [status: string, count: number][]
    // Stored attention for unloaded, unavailable or unmatched summaries.
    storedAttention: number
    overriddenCount: number
    loaded: number
    unavailable: number
    unmatched: number
    phasesNeedingAttention: number
    // True while some phase verdict is not yet the producer's.
    partialPhases: boolean
}

export function headerFacts(
    overview: V2Overview,
    states: ReadonlyMap<number, SummaryState>
): HeaderFacts {
    const counts = new Map<string, number>()
    const facts = {
        passed: 0,
        total: 0,
        storedAttention: 0,
        overriddenCount: 0,
        loaded: 0,
        unavailable: 0,
        unmatched: 0,
    }
    let recordedAttention = false
    const schemas = new Set<string>()
    for (const summary of overview.sources) {
        facts.passed += summary.passed_tests
        facts.total += summary.total_tests
        recordedAttention ||= hasStoredAttention(summary)
        schemas.add(summary.schema_version)
        const state = states.get(summary.summary_id)
        if (state?.kind !== 'loaded' || !state.matched) {
            facts.storedAttention += summary.flagged_results.length
            if (state?.kind === 'error') facts.unavailable++
            else if (state?.kind === 'loaded') facts.unmatched++
            continue
        }
        facts.loaded++
        for (const { status, analysis } of state.records) {
            if (analysis?.overridden) facts.overriddenCount++
            if (needsAttention(status))
                counts.set(status, (counts.get(status) ?? 0) + 1)
        }
    }
    const effectiveAttention = [...counts].sort(([a], [b]) => {
        const order = statusRank(a) - statusRank(b)
        if (order !== 0) return order
        if (a < b) return -1
        return a > b ? 1 : 0
    })
    const summaryCount = overview.sources.length
    const verdict = reportVerdict(
        summaryCount,
        facts.loaded,
        recordedAttention,
        effectiveAttention.length > 0
    )
    const members = participants(
        overview.phases.flatMap((phase) => {
            return phase.groups
        }),
        overview.sources
    )
    const pending = ['NOT_STARTED', 'RUNNING'].includes(overview.status)
    const outcomes = phaseCards(overview).flatMap(({ phase, summaries }) => {
        if (!phase) return []
        const outcome = phaseVerdict(summaries, states)
        return outcome ? [outcome] : []
    })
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
        effectiveAttention,
        phasesNeedingAttention: outcomes.filter((outcome) => {
            return outcome.attention
        }).length,
        partialPhases: outcomes.some((outcome) => {
            return (
                outcome.label === 'Loading verdict' ||
                outcome.label === 'Stored verdict'
            )
        }),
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

// Worst first: the failed statuses in order, then any other recorded value,
// then the settled ones.
function statusRank(status: string): number {
    const failed = FAILED_STATUSES.indexOf(status)
    if (failed >= 0) return failed
    const settled = SETTLED_STATUSES.indexOf(status)
    if (settled >= 0) return FAILED_STATUSES.length + 1 + settled
    return FAILED_STATUSES.length
}

function hasStoredAttention(summary: V2Summary): boolean {
    return !summary.overall_passed || summary.flagged_results.length > 0
}

export function phaseTitle(phase: V2Phase | null): string {
    if (!phase) return 'Results without a recorded phase'
    return phase.name || `Phase ${phase.number}`
}

export type PhaseCardData = { phase: V2Phase | null; summaries: V2Summary[] }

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

export function producerStatus(state: SummaryState | undefined): string | null {
    if (state?.kind !== 'loaded') return null
    return state.results.result_summary.overall_status
}

// An override changes the stored summary, never the producer's results.
function isResolvedByOverride(
    summary: V2Summary,
    state: SummaryState | undefined
): boolean {
    if (state?.kind !== 'loaded' || !state.matched) return false
    const { records } = state
    return (
        summary.overall_passed &&
        records.some(({ analysis }) => {
            return analysis?.overridden && analysis.stored_status === 'PASSED'
        }) &&
        !records.some(({ status }) => {
            return needsAttention(status)
        })
    )
}

// Stored rows cannot tell FAIL from ERROR or prove a pass, so the stored
// verdict stands in, under its own label, until every summary has loaded.
export function phaseVerdict(
    summaries: V2Summary[],
    states: ReadonlyMap<number, SummaryState>
): {
    label:
        | 'Producer verdict'
        | 'Producer verdict · overridden'
        | 'Loading verdict'
        | 'Stored verdict'
    text: string
    tone: ReturnType<typeof statusTone> | 'danger'
    attention: boolean
} | null {
    if (!summaries.length) return null
    const statuses = summaries
        .map((summary) => {
            return producerStatus(states.get(summary.summary_id))
        })
        .filter((status) => {
            return status !== null
        })
    if (statuses.length === summaries.length) {
        const worst = statuses.toSorted((a, b) => {
            return statusRank(a) - statusRank(b)
        })[0]
        const resolved =
            needsAttention(worst) &&
            summaries.every((summary) => {
                const state = states.get(summary.summary_id)
                const status = producerStatus(state)
                return (
                    (status !== null && !needsAttention(status)) ||
                    isResolvedByOverride(summary, state)
                )
            })
        return {
            label: resolved
                ? 'Producer verdict · overridden'
                : 'Producer verdict',
            text: worst,
            tone: statusTone(worst),
            attention: needsAttention(worst) && !resolved,
        }
    }
    const loading = summaries.some((summary) => {
        return states.get(summary.summary_id)?.kind === 'loading'
    })
    const label = loading ? 'Loading verdict' : 'Stored verdict'
    if (summaries.some(hasStoredAttention))
        return {
            label,
            text: 'NEEDS ATTENTION',
            tone: 'danger',
            attention: true,
        }
    return {
        label,
        text: 'VERDICT NOT AVAILABLE',
        tone: 'unknown',
        attention: false,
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
                record.parentName,
                name,
            ])
            const row = rows.get(key) ?? {
                key,
                phaseKey: summary.phase_key,
                name,
                parentName: record.parentName,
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

// Opening a row shows its first shown record that needs attention, else its
// first shown record. The row must show at least one record.
export function defaultRecord(
    row: ResultRow,
    shown: (i: number) => boolean
): TestRecord {
    const records = row.records.filter((_, i) => {
        return shown(i)
    })
    if (!records.length)
        throw new Error('defaultRecord: the row shows no record')
    return (
        records.find((record) => {
            return needsAttention(record.status)
        }) ?? records[0]
    )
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

export function failingHosts(record: TestRecord): string[] {
    if (!needsAttention(record.status)) return []
    const entries = record.test.per_host_results ?? []
    const hosts: string[] = []
    for (const i of record.nodeEntries)
        if (needsAttention(entries[i].status)) hosts.push(entries[i].hostname)
    return hosts
}

// Each summary's result items come from its records once loaded, else its
// stored attention positions. A summary whose read failed keeps its stored
// attention positions and is also counted as unavailable. An unmatched summary
// lists its document records but is unavailable too, because its stored
// analysis cannot be trusted. Until every summary settles, the attention is not
// yet complete.
export function attentionItems(
    overview: V2Overview,
    summaries: ReadonlyMap<number, SummaryState>
): {
    items: AttentionItem[]
    unavailable: number
    settled: boolean
    summaryNeedsAttention: boolean
} {
    const items: AttentionItem[] = []
    let unavailable = 0
    let settled = true
    let summaryNeedsAttention = false
    for (const summary of overview.sources) {
        summaryNeedsAttention ||= hasStoredAttention(summary)
        const state = summaries.get(summary.summary_id)
        if (state?.kind !== 'loaded') {
            const available = state?.kind !== 'error'
            if (!available) unavailable++
            else settled = false
            for (const { position, test_name } of summary.flagged_results)
                items.push({
                    provenance: 'stored',
                    summary,
                    position,
                    test_name,
                    available,
                })
        } else {
            if (!state.matched) unavailable++
            const provenance = state.matched ? 'matched' : 'document'
            for (const record of state.records)
                if (needsAttention(record.status))
                    items.push({ provenance, summary, record })
        }
    }
    return { items, unavailable, settled, summaryNeedsAttention }
}

export function pointerLabel(path: string): string {
    return path
        .slice(1)
        .replace(/\/(\d+)/g, '[$1]')
        .replaceAll('/', '.')
}

// Every per-host entry of the row's records, in document order. A label with
// an arrow is a directed pair, and any other label outside the environment is
// a labeled context.
export function nodeChoices(row: ResultRow): NodeChoice[] {
    return row.records.flatMap((record) => {
        const nodes = new Set(record.nodeEntries)
        return (record.test.per_host_results ?? []).map(
            (entry, i): NodeChoice => {
                const isNode = nodes.has(i)
                return {
                    record,
                    scopePath: `${record.path}/per_host_results/${i}`,
                    entry,
                    kind: isNode
                        ? 'node'
                        : entry.hostname.includes('→')
                          ? 'pair'
                          : 'context',
                }
            }
        )
    })
}

// A record opens on its first failing node entry, else its only per-host
// entry, else the whole result (null).
export function defaultScope(record: TestRecord): string | null {
    const entries = record.test.per_host_results ?? []
    const failing = record.nodeEntries.find((i) => {
        return needsAttention(entries[i].status)
    })
    if (failing !== undefined)
        return `${record.path}/per_host_results/${failing}`
    return entries.length === 1 ? `${record.path}/per_host_results/0` : null
}
