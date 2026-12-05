// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useMemo } from 'react'
import {
    countLabel,
    participants,
    phaseCards,
    summaryFacts,
    phaseVerdict,
} from './screen_test_v2_adapter'
import type { PhaseCardData, Verdict } from './screen_test_v2_adapter'
import type {
    SummaryState,
    V2Overview,
    V2Phase,
    V2Summary,
} from './screen_test_v2_types'

const UNASSIGNED_ANCHOR = 'unassigned-results'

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

function PhaseMeta({ summaries }: { summaries: V2Summary[] }) {
    const { passed, total, types } = summaryFacts(summaries)
    return (
        <div nve-layout="column gap:xs align:right" data-testid="phase-meta">
            <span nve-text="body sm">
                {passed} / {total} tests passed
            </span>
            <span nve-text="body sm muted">Type {types.join(', ')}</span>
        </div>
    )
}

function PhaseHeading({
    id,
    title,
    verdict,
}: {
    id: string
    title: string
    verdict: Verdict
}) {
    return (
        <div nve-layout="row gap:sm align:vertical-center align:wrap">
            <h3 id={`${id}-heading`} nve-text="heading sm">
                {title}
            </h3>
            <nve-badge
                data-testid="phase-verdict"
                status={verdict.status}
                prominence="emphasis"
            >
                {verdict.text}
            </nve-badge>
        </div>
    )
}

function PhaseCard({
    card: { phase, summaries },
    states,
}: {
    card: PhaseCardData
    states: ReadonlyMap<number, SummaryState>
}) {
    const verdict = phaseVerdict(summaries, states)
    const id = phase?.key ?? UNASSIGNED_ANCHOR
    const title = phaseTitle(phase)
    const participantsText = phase && participantText(phase, summaries)
    return (
        <section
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
                    <div nve-layout="row gap:md align:top align:space-between align:wrap">
                        {participantsText && (
                            <span nve-text="body sm">{participantsText}</span>
                        )}
                        {summaries.length > 0 && (
                            <PhaseMeta summaries={summaries} />
                        )}
                    </div>
                </nve-card-content>
            </nve-card>
        </section>
    )
}

export function ReportResults({
    overview,
    states,
}: {
    overview: V2Overview
    states: ReadonlyMap<number, SummaryState>
}) {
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
                        states={states}
                    />
                )
            })}
        </div>
    )
}
