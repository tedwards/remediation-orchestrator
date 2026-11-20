// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { announceContentLoaded } from './fragment_target_page'
import {
    countLabel,
    participants,
    phaseCards,
    phaseFailingHosts,
    phaseVerdict,
    producerStatus,
    resultRows,
    slurmNotation,
    statusTone,
} from './screen_test_v2_adapter'
import type { PhaseCardData } from './screen_test_v2_adapter'
import type { useSummaries } from './screen_test_v2_summaries'
import {
    DANGER_CODE,
    PhaseTable,
    ResultsToolbar,
    selectionExcluded,
} from './screen_test_v2_rows'
import { noSelection } from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type {
    SummaryState,
    V2Overview,
    V2Phase,
    V2Summary,
} from './screen_test_v2_types'

type SummaryLoader = ReturnType<typeof useSummaries>

const UNASSIGNED_ANCHOR = 'unassigned-results'

function summaryProgress(state: SummaryState | undefined): string {
    if (state?.kind === 'loading') return 'Loading summary'
    if (state?.kind === 'error') return 'Summary unavailable'
    return 'Not loaded'
}

function SummaryResult({
    summary,
    state,
}: {
    summary: V2Summary
    state: SummaryState | undefined
}) {
    const label = `summary #${summary.summary_id} · Type ${summary.test_type} · ${summary.passed_tests} / ${summary.total_tests} passed (stored)`
    const status = producerStatus(state)
    const outcome =
        status === null
            ? { kind: 'progress' as const, text: summaryProgress(state) }
            : {
                  kind: 'status' as const,
                  text: status,
                  tone: statusTone(status),
              }
    return (
        <div
            nve-layout="row gap:sm align:vertical-center align:wrap"
            data-testid="phase-source"
        >
            <span nve-text="body sm">{label}</span>
            {outcome.kind === 'progress' ? (
                <span nve-text="body sm muted">{outcome.text}</span>
            ) : (
                <nve-badge status={outcome.tone} container="flat">
                    {outcome.text}
                </nve-badge>
            )}
        </div>
    )
}

// The layout scrolls inside main, so the observer's margin must apply there.
function useRequestWhenNear(
    card: RefObject<HTMLElement | null>,
    summaries: V2Summary[],
    request: (summaryID: number) => void
): void {
    useEffect(
        function requestWhenNear() {
            if (!summaries.length) return undefined
            const element = card.current
            if (!element) throw new Error('Phase card has no element.')
            const root = element.closest('main')
            if (!root) throw new Error('Phase card is outside main.')
            const observer = new IntersectionObserver(
                function requestOnApproach(entries) {
                    const near = entries.some((entry) => {
                        return entry.isIntersecting
                    })
                    if (!near) return
                    observer.disconnect()
                    for (const summary of summaries) request(summary.summary_id)
                },
                { root, rootMargin: '200px 0px' }
            )
            observer.observe(element)
            return function stopObserving() {
                observer.disconnect()
            }
        },
        [card, summaries, request]
    )
}

function phaseTitle(phase: V2Phase | null): string {
    if (!phase) return 'Results without a recorded phase'
    return phase.name || `Phase ${phase.number}`
}

function participantText(members: ReturnType<typeof participants>): string {
    if (!members.hosts.length) return 'Participants not recorded'
    const label = countLabel(members.hosts.length, 'phase participant')
    return members.partial ? `At least ${label}` : label
}

function PhaseHeading({
    id,
    title,
    verdict,
}: {
    id: string
    title: string
    verdict: ReturnType<typeof phaseVerdict>
}) {
    const verdictLabel = verdict?.label ?? 'No results recorded'
    return (
        <div nve-layout="row gap:sm align:vertical-center align:wrap">
            <h3 id={`${id}-heading`} nve-text="heading sm">
                {title}
            </h3>
            {verdict && (
                <nve-badge
                    data-testid="phase-verdict"
                    status={verdict.tone}
                    prominence="emphasis"
                >
                    {verdict.text}
                </nve-badge>
            )}
            <span nve-text="body sm muted" data-testid="phase-verdict-label">
                {verdictLabel}
            </span>
        </div>
    )
}

function PhaseParticipants({
    text,
    members,
}: {
    text: string | null
    members: string
}) {
    if (!text) return null
    return (
        <span nve-text="body sm">
            {text} {members && <code nve-text="code">{members}</code>}
        </span>
    )
}

function PhaseFailingNodes({ nodes }: { nodes: string }) {
    if (!nodes) return null
    return (
        <span nve-text="body sm" data-testid="phase-failing-nodes">
            Recorded failing nodes{' '}
            <code nve-text="code" style={DANGER_CODE}>
                {nodes}
            </code>
        </span>
    )
}

function PhaseCard({
    card: { phase, summaries },
    summaryLoader,
    children,
}: {
    card: PhaseCardData
    summaryLoader: SummaryLoader
    children: ReactNode
}) {
    const ref = useRef<HTMLElement>(null)
    useRequestWhenNear(ref, summaries, summaryLoader.request)
    const verdict = phaseVerdict(summaries, summaryLoader.states)
    const id = phase?.key ?? UNASSIGNED_ANCHOR
    const title = phaseTitle(phase)
    const members = participants(phase?.groups ?? [], summaries)
    const participantsText = phase && participantText(members)
    const memberList = slurmNotation(members.hosts)
    const failing = phaseFailingHosts(summaries, summaryLoader.states)
    const failingList = slurmNotation(failing)
    return (
        <section
            ref={ref}
            id={id}
            aria-labelledby={`${id}-heading`}
            data-testid="phase-card"
            nve-layout="column"
        >
            <nve-card>
                <nve-card-header>
                    <PhaseHeading id={id} title={title} verdict={verdict} />
                </nve-card-header>
                <nve-card-content>
                    <div nve-layout="column gap:sm">
                        <PhaseParticipants
                            text={participantsText}
                            members={memberList}
                        />
                        <PhaseFailingNodes nodes={failingList} />
                        {summaries.map((summary) => {
                            return (
                                <SummaryResult
                                    key={summary.summary_id}
                                    summary={summary}
                                    state={summaryLoader.states.get(
                                        summary.summary_id
                                    )}
                                />
                            )
                        })}
                        {children}
                    </div>
                </nve-card-content>
            </nve-card>
        </section>
    )
}

function useRequestLinkedSummary(
    summaryID: number,
    request: (summaryID: number) => void
): void {
    useEffect(
        function requestLinkedSummary() {
            if (summaryID) request(summaryID)
        },
        [summaryID, request]
    )
}

// A link whose filters hide its selected record opens closed once its summary
// loads. Replace keeps the link's history entry and rejection notice.
function useNormalizeSelection(
    rows: ReturnType<typeof resultRows>,
    view: ReportView,
    update: UpdateView
): void {
    useEffect(
        function normalizeSelection() {
            if (selectionExcluded(rows, view))
                update(noSelection, { replace: true })
        },
        [rows, view, update]
    )
}

function useAnnounceResultRows(states: SummaryLoader['states']): void {
    useEffect(
        function announceResultRows() {
            announceContentLoaded(document.documentElement)
        },
        [states]
    )
}

export function ReportResults({
    overview,
    summaryLoader,
    view,
    update,
}: {
    overview: V2Overview
    summaryLoader: SummaryLoader
    view: ReportView
    update: UpdateView
}) {
    useRequestLinkedSummary(view.source, summaryLoader.request)
    const cards = useMemo(() => {
        return phaseCards(overview)
    }, [overview])
    const rows = useMemo(
        function loadedResultRows() {
            return resultRows(overview, summaryLoader.states)
        },
        [overview, summaryLoader.states]
    )
    useNormalizeSelection(rows, view, update)
    useAnnounceResultRows(summaryLoader.states)
    const rowsByPhase = new Map<string | null, typeof rows>()
    for (const row of rows) {
        const phaseRows = rowsByPhase.get(row.phaseKey) ?? []
        phaseRows.push(row)
        rowsByPhase.set(row.phaseKey, phaseRows)
    }
    if (!cards.length)
        return <p nve-text="body">No results recorded for this execution.</p>
    return (
        <div nve-layout="column gap:md">
            <ResultsToolbar rows={rows} view={view} update={update} />
            {cards.map((card) => {
                const phaseKey = card.phase?.key ?? null
                const phaseRows = rowsByPhase.get(phaseKey) ?? []
                return (
                    <PhaseCard
                        key={card.phase?.key ?? UNASSIGNED_ANCHOR}
                        card={card}
                        summaryLoader={summaryLoader}
                    >
                        <PhaseTable
                            rows={phaseRows}
                            view={view}
                            update={update}
                        />
                    </PhaseCard>
                )
            })}
        </div>
    )
}
