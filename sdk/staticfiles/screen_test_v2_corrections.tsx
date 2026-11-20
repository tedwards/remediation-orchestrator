// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useRef, useState } from 'react'
import type { CorrectionOwner } from './screen_test_v2_summaries'
import type { V2Category, V2Finding } from './screen_test_v2_types'

// Unknown categories remain as recorded.
export function categoryLabel(value: string, categories: V2Category[]): string {
    return (
        categories.find((item) => {
            return item.value === value
        })?.label ?? value
    )
}

// A recorded category stays visible even when no action is permitted.
export function hasFindingReview(finding: V2Finding): boolean {
    return (
        finding.can_confirm ||
        finding.can_edit ||
        finding.operator_category !== null
    )
}

function useFindingCorrection(
    finding: V2Finding,
    summaryID: number,
    categories: V2Category[],
    corrections: CorrectionOwner
) {
    const review = useRef<HTMLSpanElement>(null)
    const [category, setCategory] = useState('')
    const lock = corrections.lockOf(finding.failure_id)
    const busy = lock?.busy ?? false
    // A settled post can remove Confirm or disable Save with its cleared
    // draft, dropping focus from the button that was pressed.
    const settling = useRef(false)
    useEffect(() => {
        const settled = settling.current && !busy
        settling.current = busy
        if (settled && document.activeElement === document.body)
            review.current?.focus()
    }, [busy])
    async function rereadAnalysis(): Promise<boolean> {
        try {
            await corrections.refreshAnalysis(summaryID)
            return true
        } catch (caught) {
            window.maestro.displayNotification({
                title: 'Could not refresh PRISM analysis',
                description:
                    caught instanceof Error ? caught.message : String(caught),
                type: 'error',
                link: { text: 'Reload report', href: window.location.href },
            })
            return false
        }
    }
    async function post(confirm: boolean): Promise<void> {
        if (!corrections.begin(finding.failure_id)) return
        const chosen = confirm ? finding.prism_category : category
        try {
            const response = await window.maestro.fetch(
                '/api/v1/screen-test/classification-corrections',
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        failure_ids: [finding.failure_id],
                        operator_category: chosen,
                        // Confirm may only answer a failure nobody has
                        // answered, so it never replaces another operator's
                        // category.
                        ...(confirm ? { expect_operator_category: '' } : {}),
                    }),
                }
            )
            const text = (await response.text()).trim()
            if (response.ok) {
                window.maestro.displayNotification({
                    title: `Recorded as ${categoryLabel(chosen, categories)}`,
                    type: 'success',
                })
                await rereadAnalysis()
                setCategory('')
                return
            }
            let code: unknown
            if (response.status === 409) {
                try {
                    const body: { error?: unknown } | null = JSON.parse(text)
                    code = body?.error
                } catch {
                    /* An unrecognized conflict is handled as unknown below. */
                }
            }
            if (code === 'capture_disabled') {
                window.maestro.displayNotification({
                    title: 'Correction capture is turned off',
                    type: 'warning',
                })
                return
            }
            if (code === 'stale_correction') {
                window.maestro.displayNotification({
                    title: 'Already recorded',
                    description:
                        'A category is already recorded for this failure. Refreshing its current classification.',
                    type: 'warning',
                })
                if (await rereadAnalysis()) setCategory('')
                return
            }
            const plainText =
                response.headers
                    .get('Content-Type')
                    ?.startsWith('text/plain') ?? false
            throw new Error(
                `Correction failed (${response.status})${plainText && text ? `: ${text}` : '.'}`
            )
        } catch (caught) {
            // A failed or lost response does not prove nothing was stored, so
            // the stored classification is read back instead of a retry. If
            // that read fails too, the controls stay locked until a later
            // analysis read applies or the report reloads.
            window.maestro.displayError({
                title: 'Category may not be recorded',
                error:
                    caught instanceof Error
                        ? caught
                        : new Error(String(caught)),
            })
            corrections.markUnknown(finding.failure_id, summaryID)
            if (await rereadAnalysis()) setCategory('')
        } finally {
            corrections.finish(finding.failure_id)
        }
    }
    return {
        review,
        category,
        setCategory,
        busy,
        locked: lock !== undefined,
        confirm() {
            return post(true)
        },
        save() {
            return post(false)
        },
    }
}

export function FindingActions({
    finding,
    summaryID,
    categories,
    corrections,
}: {
    finding: V2Finding
    summaryID: number
    categories: V2Category[]
    corrections: CorrectionOwner
}) {
    const id = useId()
    const correction = useFindingCorrection(
        finding,
        summaryID,
        categories,
        corrections
    )
    if (!hasFindingReview(finding)) return null
    const disabled = correction.locked ? 'true' : 'false'
    return (
        <span
            ref={correction.review}
            tabIndex={-1}
            data-testid={`report-finding-review-${finding.failure_id}`}
            aria-busy={correction.busy}
            nve-layout="row gap:sm align:vertical-center align:wrap"
        >
            {finding.operator_category !== null && (
                <nve-badge status="accent" container="flat">
                    <nve-icon
                        slot="prefix-icon"
                        name="person"
                        aria-hidden="true"
                    />
                    Recorded as {categoryLabel(finding.category, categories)}
                </nve-badge>
            )}
            {finding.can_confirm && (
                <nve-button
                    size="sm"
                    aria-disabled={disabled}
                    onClick={() => {
                        void correction.confirm()
                    }}
                >
                    Confirm classification
                </nve-button>
            )}
            {finding.can_edit && (
                <>
                    <nve-select data-testid="report-finding-category">
                        <label htmlFor={id}>Operator category</label>
                        <select
                            id={id}
                            aria-label={`Operator category for ${finding.test_step ?? 'failure'} #${finding.failure_id}`}
                            value={correction.category}
                            disabled={correction.locked}
                            onChange={(event) => {
                                correction.setCategory(event.target.value)
                            }}
                        >
                            <option value="">Choose category</option>
                            {categories.map((item) => {
                                return (
                                    <option key={item.value} value={item.value}>
                                        {item.label}
                                    </option>
                                )
                            })}
                        </select>
                    </nve-select>
                    <nve-button
                        size="sm"
                        aria-disabled={disabled}
                        disabled={!correction.category}
                        onClick={() => {
                            void correction.save()
                        }}
                    >
                        Save classification
                    </nve-button>
                </>
            )}
        </span>
    )
}
