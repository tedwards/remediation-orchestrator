// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import type { ComponentProps } from 'react'
import {
    needsAttention,
    phaseFailingHosts,
    countLabel,
    shortHostname,
    slurmNotation,
} from './screen_test_v2_adapter'
import type {
    V2Category,
    V2Finding,
    V2Recommendation,
} from './screen_test_v2_types'
import {
    categoryLabel,
    FindingActions,
    hasFindingReview,
} from './screen_test_v2_corrections'
import { jumpToResult, useAccordionField } from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type {
    FindingView,
    NodeChoice,
    SummaryState,
    LoadedSummary,
    TestRecord,
    V2Summary,
} from './screen_test_v2_types'
import type { CorrectionOwner } from './screen_test_v2_summaries'

const PRISM_TINT = {
    background:
        'color-mix(in srgb, var(--nve-sys-visualization-categorical-violet) 6%, var(--nve-sys-layer-container-background))',
    border: 'var(--nve-ref-border-width-sm) solid color-mix(in srgb, var(--nve-sys-visualization-categorical-violet) 20%, transparent)',
    borderRadius: 'var(--nve-ref-border-radius-md)',
}

type Badge = {
    label: string
    icon: ComponentProps<'nve-icon'>['name']
} & Pick<ComponentProps<'nve-badge'>, 'status' | 'color'>

// Preserve unknown recorded values beside the native recommendation labels.
const BADGES = new Map<string, Badge>(
    Object.entries({
        ESCALATE_HARDWARE: {
            label: 'ESCALATE',
            icon: 'chip',
            status: 'danger',
        },
        HOLD_FOR_INVESTIGATION: {
            label: 'HOLD',
            icon: 'search',
            status: 'warning',
        },
        RETEST: { label: 'RETEST', icon: 'refresh', color: 'blue-cobalt' },
        running: {
            label: 'analyzing…',
            icon: 'arrow-cycle',
            status: 'running',
        },
        pending: { label: 'pending', icon: 'clock', status: 'pending' },
        failed: {
            label: 'Analysis failed',
            icon: 'exclamation-circle',
            color: 'gray-slate',
        },
    } satisfies Record<string, Badge>)
)

const PENDING_LABELS: Record<string, string> = {
    agent_running: 'classifying…',
    agent_errored: 'classifier failed',
    agent_capped: 'classifier hit its retry limit',
    budget_exhausted: 'skipped: token budget',
    unclassifiable: 'not classifiable',
}

function pendingLabel(finding: V2Finding): string {
    if (finding.category) return ''
    return (
        PENDING_LABELS[finding.classification_state ?? ''] ??
        'not classified yet'
    )
}

function hasReason(finding: V2Finding): boolean {
    return finding.classifier_source === 'agent'
        ? !!finding.description
        : finding.classifier_source === 'regex' &&
              !!(finding.normalized_reason || finding.likely_root_cause)
}

function classification(
    category: string,
    pending: string,
    categories: V2Category[]
): string {
    return category ? categoryLabel(category, categories) : pending
}

// An analysis that has not completed reads as its status, never as a
// verdict. A value outside the native set shows as recorded.
function RecommendationBadge({
    recommendation: { status, recommendation },
}: {
    recommendation: V2Recommendation
}) {
    const recorded =
        status === 'completed' ? (recommendation ?? status) : status
    const badge = BADGES.get(recorded) ?? {
        label: recorded,
        icon: 'question-mark-circle',
        color: 'gray-slate',
    }
    return (
        <nve-badge
            data-testid="report-prism-recommendation"
            container="flat"
            status={badge.status}
            color={badge.color}
        >
            <nve-icon slot="prefix-icon" name={badge.icon} />
            {badge.label}
        </nve-badge>
    )
}

export function PhasePrism({
    summary,
    states,
    update,
}: {
    summary: V2Summary
    states: ReadonlyMap<number, SummaryState>
    update: UpdateView
}) {
    const state = states.get(summary.summary_id)
    if (state?.kind !== 'loaded') return null
    const { analysis, records } = state
    if (!state.matched || !analysis.recommendation) return null
    const attention = records.filter((record) => {
        return needsAttention(record.status)
    })
    const tests = new Map<string, TestRecord>()
    const names = new Map<string, number>()
    for (const record of attention) {
        const name = record.test.test_name
        const key = JSON.stringify([record.parentName, name])
        if (tests.has(key)) continue
        tests.set(key, record)
        names.set(name, (names.get(name) ?? 0) + 1)
    }
    const hosts = phaseFailingHosts([summary], states)
    const hostScope = hosts.length ? (
        <code nve-text="code">{slurmNotation(hosts.map(shortHostname))}</code>
    ) : (
        'Shared group; no failing host attributed'
    )
    const attentionText = `${countLabel(attention.length, 'result')} ${attention.length === 1 ? 'needs' : 'need'} attention`
    const inspectButtons = [...tests.values()].map((record) => {
        const repeated =
            record.parentName !== null &&
            (names.get(record.test.test_name) ?? 0) > 1
        const label = `Inspect ${record.test.test_name}${repeated ? ` · Subtest of ${record.parentName}` : ''}`
        return (
            <nve-button
                data-testid="report-prism-inspect"
                key={record.path}
                container="inline"
                size="sm"
                onClick={function inspectResult() {
                    update(jumpToResult(record))
                }}
            >
                {label}
            </nve-button>
        )
    })
    return (
        <section
            aria-label={`PRISM Analysis for summary #${summary.summary_id}`}
            data-testid="phase-prism"
            nve-layout="row gap:sm align:vertical-center align:wrap pad:sm"
            style={PRISM_TINT}
        >
            <strong nve-text="body sm">PRISM Analysis</strong>
            <RecommendationBadge recommendation={analysis.recommendation} />
            <span nve-text="body sm">
                summary {`#${summary.summary_id}`} · {attentionText} ·{' '}
                {hostScope}
            </span>
            {analysis.recommendation.status_reason && (
                <span nve-text="body sm">
                    Recorded adjustment: {analysis.recommendation.status_reason}
                </span>
            )}
            {inspectButtons}
        </section>
    )
}

type Group = {
    view: FindingView
    nodes: Set<string>
    contexts: Set<string>
    unscoped: boolean
}

function groupFindings(
    findings: FindingView[],
    entries: Map<string, NodeChoice>
): Group[] {
    const groups = new Map<string, Group>()
    for (const view of findings) {
        const { finding } = view
        // A correction replaces the classifier attribution that is shown.
        const key = JSON.stringify([
            finding.category || pendingLabel(finding),
            finding.operator_category !== null
                ? 'operator'
                : finding.classifier_source,
        ])
        const group = groups.get(key) ?? {
            view,
            nodes: new Set<string>(),
            contexts: new Set<string>(),
            unscoped: false,
        }
        groups.set(key, group)
        const entry = entries.get(view.scopePath ?? '')
        if (!entry) group.unscoped = true
        else if (entry.kind === 'node')
            group.nodes.add(shortHostname(entry.entry.hostname))
        else group.contexts.add(entry.entry.hostname)
    }
    return [...groups.values()]
}

function ClassificationLine({
    group: { view, nodes, contexts, unscoped },
    record,
    categories,
}: {
    group: Group
    record: TestRecord
    categories: V2Category[]
}) {
    const { finding } = view
    // A per-host result's finding without an entry is not known to apply to
    // any one of them.
    const scope = [
        slurmNotation([...nodes]),
        ...contexts,
        unscoped &&
            record.test.per_host_results?.length &&
            'Exact result scope not recorded',
    ]
        .filter(Boolean)
        .join(' · ')
    const color = finding.category ? 'purple-violet' : 'gray-slate'
    const label = classification(
        finding.category,
        pendingLabel(finding),
        categories
    )
    const corrected = finding.operator_category !== null
    const attribution = corrected
        ? 'Operator correction'
        : finding.classifier_source
    const separator = attribution && scope ? ' · ' : ''
    return (
        <span
            data-testid="report-prism-classification"
            nve-layout="row gap:sm align:vertical-center align:wrap"
        >
            <nve-badge container="flat" color={color}>
                {corrected && (
                    <nve-icon
                        slot="prefix-icon"
                        name="person"
                        aria-hidden="true"
                    />
                )}
                {label}
            </nve-badge>
            {(attribution || scope) && (
                <span nve-text="body sm muted">
                    {corrected ? (
                        attribution
                    ) : (
                        <span style={{ textTransform: 'uppercase' }}>
                            {attribution}
                        </span>
                    )}
                    {separator}
                    {scope}
                </span>
            )}
        </span>
    )
}

function NativeReason({ finding }: { finding: V2Finding }) {
    if (finding.classifier_source === 'agent') return <>{finding.description}</>
    if (finding.classifier_source !== 'regex') return null
    const separator =
        finding.normalized_reason && finding.likely_root_cause ? ' · ' : ''
    return (
        <>
            {finding.normalized_reason && (
                <span>{finding.normalized_reason}</span>
            )}
            {separator}
            {finding.likely_root_cause && (
                <span>{finding.likely_root_cause}</span>
            )}
        </>
    )
}

function ReasonLine({
    view,
    record,
    categories,
    listed,
    corrections,
}: {
    view: FindingView
    record: TestRecord
    categories: V2Category[]
    listed: boolean
    corrections: CorrectionOwner
}) {
    const { finding } = view
    const recorded = hasReason(finding)
    const corrected = finding.operator_category !== null
    // A corrected finding's reasoning is still PRISM's, so it names what PRISM
    // recorded.
    const attributed = listed || corrected
    const reviewable = hasFindingReview(finding)
    if (!attributed && !recorded && !reviewable) return null
    const step = finding.test_step ?? record.test.test_name
    const recordedCategory = classification(
        finding.prism_category,
        pendingLabel(finding),
        categories
    )
    const separator = recorded ? ': ' : ''
    return (
        <div nve-layout="column gap:sm">
            {(attributed || recorded) && (
                <p data-testid="report-prism-reasoning-line" nve-text="body sm">
                    {attributed && (
                        <>
                            {step}
                            {recordedCategory && (
                                <>
                                    {' · '}
                                    {recordedCategory}
                                </>
                            )}
                            {finding.classifier_source && (
                                <>
                                    {' · '}
                                    <span
                                        style={{ textTransform: 'uppercase' }}
                                    >
                                        {finding.classifier_source}
                                    </span>
                                </>
                            )}
                            {separator}
                        </>
                    )}
                    <NativeReason finding={finding} />
                </p>
            )}
            <FindingActions
                finding={finding}
                summaryID={record.summaryID}
                categories={categories}
                corrections={corrections}
            />
        </div>
    )
}

// Unscoped findings remain visible beside a selected entry, with disclosure.
export function PrismDecision({
    summary: { analysis, matched },
    record,
    entries,
    choice,
    categories,
    corrections,
    view,
    update,
}: {
    summary: LoadedSummary
    record: TestRecord
    entries: NodeChoice[]
    choice?: NodeChoice
    categories: V2Category[]
    corrections: CorrectionOwner
    view: ReportView
    update: UpdateView
}) {
    const accordion = useAccordionField(view, update, 'reasoning')
    const { recommendation, trace_url } = analysis
    const all = record.findings
    if (!matched || (!recommendation && !all.length)) return null
    // Row entries span every record of the row, and pointers repeat across summaries,
    // so only this record's entries resolve its findings.
    const own = new Map(
        entries
            .filter((item) => {
                return item.record === record
            })
            .map((item) => {
                return [item.scopePath, item]
            })
    )
    const findings = all.filter((finding) => {
        return (
            !choice ||
            finding.scopePath === null ||
            finding.scopePath === choice.scopePath
        )
    })
    const groups = groupFindings(findings, own)
    const showReasoning = !!(
        recommendation?.summary_text ||
        trace_url ||
        findings.some(({ finding }) => {
            return hasReason(finding) || hasFindingReview(finding)
        })
    )
    const listed = findings.length > 1
    return (
        <div
            data-testid="report-prism"
            nve-layout="column gap:sm pad:sm"
            style={PRISM_TINT}
        >
            <span nve-layout="row gap:sm align:vertical-center align:wrap">
                <strong nve-text="body sm">PRISM Analysis</strong>
                {recommendation && (
                    <>
                        <RecommendationBadge recommendation={recommendation} />
                        <span nve-text="body sm muted">
                            Recorded for the whole summary · summary{' '}
                            {`#${record.summaryID}`}
                        </span>
                    </>
                )}
            </span>
            {groups.map((group) => {
                return (
                    <ClassificationLine
                        key={group.view.finding.failure_id}
                        group={group}
                        record={record}
                        categories={categories}
                    />
                )
            })}
            {!findings.length && (
                <span nve-text="body sm muted">
                    No failure classification applies to this selected result.
                </span>
            )}
            {recommendation?.status_reason && (
                <span nve-text="body sm">
                    Recorded adjustment: {recommendation.status_reason}
                </span>
            )}
            {showReasoning && (
                <nve-accordion
                    data-testid="report-prism-reasoning"
                    ref={accordion.ref}
                    behavior-expand
                    container="flat"
                    expanded={accordion.expanded}
                >
                    <nve-accordion-header data-testid="report-prism-reasoning-header">
                        Recorded PRISM reasoning
                    </nve-accordion-header>
                    <nve-accordion-content>
                        <div nve-layout="column gap:sm">
                            {recommendation?.summary_text && (
                                <p
                                    data-testid="report-prism-reasoning-line"
                                    nve-text="body sm"
                                >
                                    {recommendation.summary_text}
                                </p>
                            )}
                            {findings.map((view) => {
                                return (
                                    <ReasonLine
                                        key={view.finding.failure_id}
                                        view={view}
                                        record={record}
                                        categories={categories}
                                        listed={listed}
                                        corrections={corrections}
                                    />
                                )
                            })}
                            {trace_url && (
                                <a nve-text="body sm link" href={trace_url}>
                                    Full PRISM trace{' '}
                                    <nve-icon
                                        name="arrow-angle"
                                        size="sm"
                                        aria-hidden="true"
                                    />
                                </a>
                            )}
                        </div>
                    </nve-accordion-content>
                </nve-accordion>
            )}
        </div>
    )
}
