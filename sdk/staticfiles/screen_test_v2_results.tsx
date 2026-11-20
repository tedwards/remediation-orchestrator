// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef } from 'react'
import type { RefObject } from 'react'
import {
    countLabel,
    participants,
    phaseCards,
    phaseVerdict,
    producerStatus,
    statusTone,
} from './screen_test_v2_adapter'
import type { PhaseCardData } from './screen_test_v2_adapter'
import type { useSummaries } from './screen_test_v2_summaries'
import type { ReportView } from './screen_test_v2_state'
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

function participantText(phase: V2Phase, summaries: V2Summary[]): string {
    const members = participants(phase.groups, summaries)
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

function PhaseCard({
    card: { phase, summaries },
    summaryLoader,
}: {
    card: PhaseCardData
    summaryLoader: SummaryLoader
}) {
    const ref = useRef<HTMLElement>(null)
    useRequestWhenNear(ref, summaries, summaryLoader.request)
    const verdict = phaseVerdict(summaries, summaryLoader.states)
    const id = phase?.key ?? UNASSIGNED_ANCHOR
    const title = phaseTitle(phase)
    const participantsText = phase && participantText(phase, summaries)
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
                        {participantsText && (
                            <span nve-text="body sm">{participantsText}</span>
                        )}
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

export function ReportResults({
    overview,
    summaryLoader,
    view,
}: {
    overview: V2Overview
    summaryLoader: SummaryLoader
    view: ReportView
}) {
    useRequestLinkedSummary(view.source, summaryLoader.request)
    const cards = useMemo(() => {
        return phaseCards(overview)
    }, [overview])
    if (!cards.length)
        return <p nve-text="body">No results recorded for this execution.</p>
    return (
        <div nve-layout="column gap:md">
            {cards.map((card) => {
                return (
                    <PhaseCard
                        key={card.phase?.key ?? UNASSIGNED_ANCHOR}
                        card={card}
                        summaryLoader={summaryLoader}
                    />
                )
            })}
        </div>
    )
}
