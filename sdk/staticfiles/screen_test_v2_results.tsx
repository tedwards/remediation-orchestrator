// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { announceContentLoaded } from './fragment_target_page'
import {
    countLabel,
    participants,
    phaseCards,
    phaseFailingHosts,
    phaseTitle,
    phaseVerdict,
    producerStatus,
    slurmNotation,
    statusTone,
} from './screen_test_v2_adapter'
import type { PhaseCardData } from './screen_test_v2_adapter'
import { PhasePrism } from './screen_test_v2_prism'
import { useNearViewport } from './screen_test_v2_summaries'
import type { useSummaries } from './screen_test_v2_summaries'
import { DANGER_CODE, PhaseTable, ResultsToolbar } from './screen_test_v2_rows'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type {
    ResultRow,
    SummaryState,
    V2Overview,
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

function useRequestWhenNear(
    near: boolean,
    summaries: V2Summary[],
    request: (summaryID: number) => void
): void {
    useEffect(
        function requestWhenNear() {
            if (near)
                for (const summary of summaries) request(summary.summary_id)
        },
        [near, summaries, request]
    )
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
    update,
    children,
}: {
    card: PhaseCardData
    summaryLoader: SummaryLoader
    update: UpdateView
    children: ReactNode
}) {
    const { ref, near } = useNearViewport()
    useRequestWhenNear(near, summaries, summaryLoader.request)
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
                                <PhasePrism
                                    key={summary.summary_id}
                                    summary={summary}
                                    states={summaryLoader.states}
                                    update={update}
                                />
                            )
                        })}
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
    rows,
    summaryLoader,
    view,
    update,
}: {
    overview: V2Overview
    rows: ResultRow[]
    summaryLoader: SummaryLoader
    view: ReportView
    update: UpdateView
}) {
    useRequestLinkedSummary(view.source, summaryLoader.request)
    const cards = useMemo(() => {
        return phaseCards(overview)
    }, [overview])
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
                        update={update}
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
