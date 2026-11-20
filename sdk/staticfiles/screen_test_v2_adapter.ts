// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import type {
    RawTest,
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

const FAILED_STATUSES = ['FAIL', 'ERROR', 'TIMEOUT', 'ABORTED']
const SETTLED_STATUSES = ['SKIPPED', 'PASS']

// Every value except PASS and SKIPPED needs attention, so a status this page
// does not know is never hidden.
function needsAttention(status: string): boolean {
    return !SETTLED_STATUSES.includes(status)
}

// Stored analysis uses pre-order, so association must keep the same order.
function flattenTests(tests: RawTest[]): RawTest[] {
    return tests.flatMap((test) => {
        return [test, ...flattenTests(test.subtests ?? [])]
    })
}

export function loadedSummary(
    results: ResultsDocument,
    analysis: V2Analysis
): LoadedSummary {
    const { tests } = results.results
    const flattened = flattenTests(tests)
    const { results: testAnalyses } = analysis
    const matched =
        testAnalyses.length === flattened.length &&
        flattened.every((test, position) => {
            return test.test_name === testAnalyses[position].test_name
        })
    const records = flattened.map((test, position): TestRecord => {
        if (!matched) return { status: test.status, analysis: null }
        const testAnalysis = testAnalyses[position]
        const { stored_status, overridden } = testAnalysis
        // Stored FAILED drops the producer's precise failure status, so the
        // page keeps the producer's status.
        const status =
            overridden && stored_status === 'PASSED' ? 'PASS' : test.status
        return { status, analysis: testAnalysis }
    })
    return { kind: 'loaded', results, analysis, matched, records }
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
