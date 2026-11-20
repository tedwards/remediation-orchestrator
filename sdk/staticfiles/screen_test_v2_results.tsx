// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { announceContentLoaded } from './fragment_target_page'
import { reportResultsView } from './screen_test_v2_adapter'
import type {
    PhaseCardView,
    Verdict,
    ResultFilters,
    ResultRowView,
} from './screen_test_v2_adapter'
import { DANGER_CODE, PhaseTable, ResultsToolbar } from './screen_test_v2_rows'
import { noSelection, selectResult } from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type { SummaryState, V2Overview } from './screen_test_v2_types'

function PhaseMeta({ tests }: { tests: NonNullable<PhaseCardView['tests']> }) {
    return (
        <div nve-layout="column gap:xs align:right" data-testid="phase-meta">
            <span nve-text="body sm">
                {tests.passed} / {tests.total} tests passed
            </span>
            <span nve-text="body sm muted">Type {tests.types.join(', ')}</span>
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
    view,
    children,
}: {
    view: PhaseCardView
    children: ReactNode
}) {
    return (
        <section
            id={view.id}
            aria-labelledby={`${view.id}-heading`}
            data-testid="phase-card"
            nve-layout="column"
        >
            <nve-card>
                <nve-card-header>
                    <PhaseHeading
                        id={view.id}
                        title={view.title}
                        verdict={view.verdict}
                    />
                </nve-card-header>
                <nve-card-content>
                    <div nve-layout="row gap:md align:top align:space-between align:wrap">
                        {view.participants && (
                            <span nve-text="body sm">
                                {view.participants}{' '}
                                {view.members && (
                                    <code nve-text="code">{view.members}</code>
                                )}
                            </span>
                        )}
                        {view.tests && <PhaseMeta tests={view.tests} />}
                    </div>
                    {view.failingNodes && (
                        <span
                            nve-text="body sm"
                            data-testid="phase-failing-nodes"
                        >
                            Recorded failing nodes{' '}
                            <code nve-text="code" style={DANGER_CODE}>
                                {view.failingNodes}
                            </code>
                        </span>
                    )}
                    {children}
                </nve-card-content>
            </nve-card>
        </section>
    )
}

function useResults(
    overview: V2Overview,
    states: ReadonlyMap<number, SummaryState>,
    view: ReportView,
    update: UpdateView
) {
    const results = useMemo(() => {
        return reportResultsView(overview, states, view)
    }, [overview, states, view])
    // A link whose filters hide its selected record opens closed once loaded.
    // Replace preserves that link's history entry and rejection notice.
    useEffect(
        function normalizeSelection() {
            if (results.selectionExcluded)
                update(noSelection, { replace: true })
        },
        [results.selectionExcluded, view, update]
    )
    useEffect(
        function announceResultRows() {
            announceContentLoaded(document.documentElement)
        },
        [states]
    )
    function activate(row: ResultRowView): void {
        update(row.selected ? noSelection : selectResult(row.record))
    }
    function filter(key: keyof ResultFilters, value: string): void {
        update({ [key]: value })
    }
    return { results, activate, filter }
}

export function ReportResults({
    overview,
    states,
    view,
    update,
}: {
    overview: V2Overview
    states: ReadonlyMap<number, SummaryState>
    view: ReportView
    update: UpdateView
}) {
    const { results, activate, filter } = useResults(
        overview,
        states,
        view,
        update
    )
    if (!results.phases.length)
        return <p nve-text="body">No results recorded for this execution.</p>
    return (
        <div nve-layout="column gap:md">
            <ResultsToolbar view={results.toolbar} onFilterChange={filter} />
            {results.phases.map(({ card, table }) => {
                return (
                    <PhaseCard key={card.id} view={card}>
                        <PhaseTable view={table} onRowActivate={activate} />
                    </PhaseCard>
                )
            })}
        </div>
    )
}
