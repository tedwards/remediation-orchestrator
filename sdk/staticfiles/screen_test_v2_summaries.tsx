// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { loadedSummary } from './screen_test_v2_adapter'
import { failureAction, readAnalysis, readSummary } from './screen_test_v2_api'
import type { SummaryState, V2Summary } from './screen_test_v2_types'

// near turns true once, within 200px of the scrolling main element, and never
// resets.
export function useNearViewport() {
    const ref = useRef<HTMLElement>(null)
    const [near, setNear] = useState(false)
    useEffect(function observeApproach() {
        const element = ref.current
        if (!element) throw new Error('Observed section has no element.')
        // The layout scrolls inside main, so the margin must apply there.
        const root = element.closest('main')
        if (!root) throw new Error('Observed section is outside main.')
        const observer = new IntersectionObserver(
            function markNear(entries) {
                const approaching = entries.some((entry) => {
                    return entry.isIntersecting
                })
                if (!approaching) return
                observer.disconnect()
                setNear(true)
            },
            { root, rootMargin: '200px 0px' }
        )
        observer.observe(element)
        return function stopObserving() {
            observer.disconnect()
        }
    }, [])
    return { ref, near }
}

// busy covers a post and its read-back. unknownAfter is the summary's refresh
// sequence when the outcome became unknown, and only an applied read started
// after it settles that outcome.
export type CorrectionLock = {
    busy: boolean
    unknownAfter?: { summaryID: number; sequence: number }
}

// The drawer remounts its findings, so their locks live with the summaries.
export type CorrectionOwner = {
    lockOf(failureID: number): CorrectionLock | undefined
    begin(failureID: number): boolean
    markUnknown(failureID: number, summaryID: number): void
    finish(failureID: number): void
    refreshAnalysis(summaryID: number): Promise<void>
}

// An absent state means the summary has not been requested. refreshAnalysis
// re-reads only a loaded summary's analysis, keeping its results. Only the
// newest refresh of a summary may replace its analysis or report its error.
export function useSummaries(summaries: readonly V2Summary[]): {
    states: ReadonlyMap<number, SummaryState>
    request: (summaryID: number) => void
    retry: (summaryID: number) => void
    corrections: CorrectionOwner
} {
    const [states, setStates] = useState<ReadonlyMap<number, SummaryState>>(
        () => {
            return new Map()
        }
    )
    const summariesByID = useMemo(() => {
        return new Map(
            summaries.map((summary) => {
                return [summary.summary_id, summary]
            })
        )
    }, [summaries])
    const latest = useRef(states)
    useEffect(() => {
        latest.current = states
    }, [states])
    const refreshes = useRef(new Map<number, number>())
    const [locks, setLocks] = useState<ReadonlyMap<number, CorrectionLock>>(
        () => {
            return new Map()
        }
    )
    // The ref answers a second activation before the state commits.
    const lockRef = useRef(locks)
    const updateLocks = useCallback(
        (change: (next: Map<number, CorrectionLock>) => void) => {
            const next = new Map(lockRef.current)
            change(next)
            lockRef.current = next
            setLocks(next)
        },
        []
    )
    const requested = useRef(new Set<number>())
    const controller = useRef(new AbortController())
    // A remount, as StrictMode does in development, must request again.
    useEffect(function abortOnUnmount() {
        const ids = requested.current
        return function abortRequests() {
            controller.current.abort()
            ids.clear()
        }
    }, [])
    const request = useCallback(
        function request(summaryID: number) {
            if (requested.current.has(summaryID)) return
            const summary = summariesByID.get(summaryID)
            if (!summary)
                throw new Error(`Unknown report summary ${summaryID}.`)
            requested.current.add(summaryID)
            if (controller.current.signal.aborted) {
                controller.current = new AbortController()
            }
            const { signal } = controller.current
            function settle(state: SummaryState): void {
                if (signal.aborted) return
                setStates((previous) => {
                    return new Map(previous).set(summaryID, state)
                })
            }
            settle({ kind: 'loading' })
            readSummary(summary, signal)
                .then(function attachAnalysis({ results, analysis }) {
                    settle(loadedSummary(results, analysis))
                })
                .catch(function recordFailure(error: unknown) {
                    settle({
                        kind: 'error',
                        message:
                            error instanceof Error
                                ? error.message
                                : String(error),
                        action: failureAction(error),
                    })
                })
        },
        [summariesByID]
    )
    const retry = useCallback(
        function retry(summaryID: number) {
            requested.current.delete(summaryID)
            request(summaryID)
        },
        [request]
    )
    const refreshAnalysis = useCallback(
        async (summaryID: number) => {
            const { signal } = controller.current
            if (signal.aborted) return
            const state = latest.current.get(summaryID)
            const summary = summariesByID.get(summaryID)
            if (state?.kind !== 'loaded' || !summary)
                throw new Error(`Report summary ${summaryID} is not loaded.`)
            const sequence = (refreshes.current.get(summaryID) ?? 0) + 1
            refreshes.current.set(summaryID, sequence)
            try {
                const analysis = await readAnalysis(summary, signal)
                if (
                    signal.aborted ||
                    refreshes.current.get(summaryID) !== sequence
                )
                    return
                const refreshed = loadedSummary(state.results, analysis)
                setStates((previous) => {
                    return new Map(previous).set(summaryID, refreshed)
                })
                updateLocks((next) => {
                    for (const [failureID, lock] of next) {
                        const after = lock.unknownAfter
                        if (after?.summaryID !== summaryID) continue
                        if (sequence <= after.sequence) continue
                        if (lock.busy) next.set(failureID, { busy: true })
                        else next.delete(failureID)
                    }
                })
            } catch (caught) {
                if (
                    !signal.aborted &&
                    refreshes.current.get(summaryID) === sequence
                )
                    throw caught
            }
        },
        [summariesByID, updateLocks]
    )
    const corrections = useMemo((): CorrectionOwner => {
        return {
            lockOf(failureID) {
                return locks.get(failureID)
            },
            begin(failureID) {
                if (lockRef.current.has(failureID)) return false
                updateLocks((next) => {
                    next.set(failureID, { busy: true })
                })
                return true
            },
            markUnknown(failureID, summaryID) {
                const sequence = refreshes.current.get(summaryID) ?? 0
                updateLocks((next) => {
                    next.set(failureID, {
                        busy: true,
                        unknownAfter: { summaryID, sequence },
                    })
                })
            },
            finish(failureID) {
                updateLocks((next) => {
                    const after = next.get(failureID)?.unknownAfter
                    if (after)
                        next.set(failureID, {
                            busy: false,
                            unknownAfter: after,
                        })
                    else next.delete(failureID)
                })
            },
            refreshAnalysis,
        }
    }, [locks, updateLocks, refreshAnalysis])
    return { states, request, retry, corrections }
}

function useSummaryRetry(
    state: SummaryState | undefined,
    onRetry: () => void,
    restoreFocus: () => void
): () => void {
    const retrying = useRef(false)
    // Retry removes the notice and its button. Restore focus only if it fell to
    // body.
    useEffect(
        function restoreFocusAfterRetry() {
            if (!retrying.current) return
            if (document.activeElement === document.body) restoreFocus()
            if (state?.kind !== 'loading') retrying.current = false
        },
        [state, restoreFocus]
    )
    function retry(): void {
        if (retrying.current) return
        retrying.current = true
        onRetry()
    }
    return retry
}

export function SummaryNotice({
    summary,
    state,
    onRetry,
    restoreFocus,
}: {
    summary: V2Summary
    state: SummaryState | undefined
    onRetry: () => void
    restoreFocus: () => void
}) {
    const retry = useSummaryRetry(state, onRetry, restoreFocus)
    const label = `summary #${summary.summary_id}`
    if (state?.kind === 'loaded' && !state.matched)
        return (
            <nve-alert status="warning" data-testid="report-source-notice">
                Analysis could not be matched for {label}. Its results are shown
                as recorded.
            </nve-alert>
        )
    if (state?.kind !== 'error') return null
    const recovery =
        state.action === 'retry'
            ? { label: 'Retry', run: retry }
            : {
                  label: 'Reload report',
                  run: function reloadReport() {
                      window.location.reload()
                  },
              }
    return (
        <nve-alert status="danger" data-testid="report-source-notice">
            Could not load {label}. {state.message}
            {state.action && (
                <nve-button
                    slot="actions"
                    size="sm"
                    container="flat"
                    onClick={recovery.run}
                >
                    {recovery.label}
                </nve-button>
            )}
        </nve-alert>
    )
}

export function useRequestSummaries(
    summaries: readonly V2Summary[],
    request: (summaryID: number) => void
): void {
    useEffect(
        function requestSummaries() {
            for (const summary of summaries) request(summary.summary_id)
        },
        [summaries, request]
    )
}
