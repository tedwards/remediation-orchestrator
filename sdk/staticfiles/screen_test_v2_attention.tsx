// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react'
import {
    attentionItems,
    countLabel,
    phaseTitle,
} from './screen_test_v2_adapter'
import { jumpToResult } from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type {
    AttentionItem,
    SummaryState,
    V2Overview,
} from './screen_test_v2_types'

function attentionLabel(
    item: AttentionItem,
    phases: Map<string, string>
): string {
    const phaseName =
        item.summary.phase_key && phases.get(item.summary.phase_key)
    const where = phaseName ? `${phaseName} / ` : ''
    if (item.provenance === 'stored')
        return `${where}${item.test_name} · Needs attention (stored)`
    const recorded = `${where}${item.record.test.test_name} · ${item.record.status}`
    if (item.provenance === 'matched') return recorded
    return `${recorded} · not matched to stored results`
}

type PendingChoice = { summaryID: number; position: number; view: ReportView }

// A stored choice waits for its summary, then opens the record at its stored
// position only when the summary matched. Any user view change after the
// choice, such as a filter or Back, wins over it. A fix the page makes itself
// does not.
function usePendingStoredChoice(
    summaries: ReadonlyMap<number, SummaryState>,
    view: ReportView,
    update: UpdateView
) {
    const [pending, setPending] = useState<PendingChoice | null>(null)
    useEffect(
        function openPendingChoice() {
            if (!pending) return
            if (pending.view !== view) {
                setPending(view.replace ? { ...pending, view } : null)
                return
            }
            function reject(rejection: string): void {
                update({}, { replace: true, rejection, basis: view })
            }
            const state = summaries.get(pending.summaryID)
            if (state?.kind === 'error') {
                setPending(null)
                reject(
                    `The stored result cannot open because summary #${pending.summaryID} is unavailable.`
                )
                return
            }
            if (state?.kind !== 'loaded') return
            setPending(null)
            if (!state.matched) {
                reject(
                    `The stored result cannot open because the analysis of summary #${pending.summaryID} is not matched to its document.`
                )
                return
            }
            const record = state.records[pending.position]
            if (!record) {
                reject(
                    'The stored result is not present in the recorded document.'
                )
                return
            }
            update(jumpToResult(record))
        },
        [pending, summaries, update, view]
    )
    return setPending
}

function itemKey(item: AttentionItem): string {
    if (item.provenance === 'stored')
        return `${item.summary.summary_id}:#${item.position}`
    return `${item.summary.summary_id}:${item.record.path}`
}

function AttentionMenuItem({
    item,
    phases,
    onChoose,
}: {
    item: AttentionItem
    phases: Map<string, string>
    onChoose: (item: AttentionItem) => void
}) {
    const disabled = item.provenance === 'stored' && !item.available
    return (
        <nve-menu-item
            data-testid="report-attention-item"
            disabled={disabled || undefined}
            onClick={function chooseItem() {
                onChoose(item)
            }}
        >
            {attentionLabel(item, phases)}
        </nve-menu-item>
    )
}

function attentionCount(
    items: number,
    unavailable: number,
    settled: boolean
): string {
    if (items) return String(items)
    if (!settled) return 'Not yet known'
    return unavailable ? 'Unavailable' : 'Recorded summary'
}

export function NeedAttention({
    overview,
    summaries,
    request,
    update,
    view,
}: {
    overview: V2Overview
    summaries: ReadonlyMap<number, SummaryState>
    request: (summaryID: number) => void
    update: UpdateView
    view: ReportView
}) {
    const menu = useRef<HTMLElement>(null)
    const setPending = usePendingStoredChoice(summaries, view, update)
    const { items, unavailable, settled, summaryNeedsAttention } =
        attentionItems(overview, summaries)
    // A false zero is never shown.
    if (!items.length && !unavailable && !summaryNeedsAttention && settled)
        return null
    const phases = new Map(
        overview.phases.map((phase) => {
            return [phase.key, phaseTitle(phase)]
        })
    )
    function choose(item: AttentionItem): void {
        const element = menu.current
        if (element?.matches(':popover-open')) element.hidePopover()
        if (item.provenance !== 'stored') {
            // A loaded choice must cancel any pending stored choice.
            setPending(null)
            update(jumpToResult(item.record))
            return
        }
        request(item.summary.summary_id)
        setPending({
            summaryID: item.summary.summary_id,
            position: item.position,
            view,
        })
    }
    const count = attentionCount(items.length, unavailable, settled)
    const showSummaryNote = summaryNeedsAttention && !items.length
    return (
        <>
            <nve-button
                id="report-attention"
                data-testid="report-attention"
                size="sm"
                popovertarget="report-attention-menu"
            >
                Need Attention • {count}
            </nve-button>
            <nve-dropdown
                ref={menu}
                id="report-attention-menu"
                data-testid="report-attention-menu"
                anchor="report-attention"
                position="bottom"
                alignment="end"
            >
                {unavailable > 0 && (
                    <p nve-text="body sm muted">
                        Unavailable for {countLabel(unavailable, 'summary')}
                    </p>
                )}
                {!settled && (
                    <p nve-text="body sm muted">
                        Not yet known until every summary loads
                    </p>
                )}
                {showSummaryNote && (
                    <p nve-text="body sm muted">
                        Recorded summary needs attention
                    </p>
                )}
                <nve-menu>
                    {items.map((item) => {
                        return (
                            <AttentionMenuItem
                                key={itemKey(item)}
                                item={item}
                                phases={phases}
                                onChoose={choose}
                            />
                        )
                    })}
                </nve-menu>
            </nve-dropdown>
        </>
    )
}
