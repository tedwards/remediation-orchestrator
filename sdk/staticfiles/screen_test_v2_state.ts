// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from 'react'
import { useUrlSyncedState } from './components/useUrlSyncedState'
import { PAGE_SIZE_OPTIONS } from './components/table/DataTable'
import { decodeFragment } from './fragment_target'
import { defaultScope } from './screen_test_v2_adapter'
import type { TestRecord, V2Overview, V2Phase } from './screen_test_v2_types'

// A choice lists its default first.
type Field =
    'text' | 'flag' | 'page' | 'id' | 'size' | readonly [string, string]

// Show more metric evidence before paging without changing the shared table's
// default. This must remain one of PAGE_SIZE_OPTIONS so the native pager can
// represent it.
const DEFAULT_METRIC_SIZE = 100

const FIELDS = {
    test: 'text',
    node: 'text',
    status: 'text',
    // The summary ID (shared as source), generation and test pointer are one
    // shareable selection.
    source: 'id',
    updated: 'text',
    path: 'text',
    // A per-host entry pointer under path. Empty means the whole result.
    scope: 'text',
    nodes: ['attention', 'all'],
    expanded: 'flag',
    reasoning: 'flag',
    metric_query: 'text',
    metric_mode: ['criteria', 'all'],
    metric_page: 'page',
    // The page means different rows at another size, so a link carries both.
    metric_size: 'size',
    artifact: 'text',
    configuration: 'flag',
    settings: 'flag',
} as const satisfies Record<string, Field>

type Decoded<F extends Field> = F extends 'text'
    ? string
    : F extends 'flag'
      ? boolean
      : F extends 'page' | 'id' | 'size'
        ? number
        : F[number]

export type ReportView = {
    -readonly [K in keyof typeof FIELDS]: Decoded<(typeof FIELDS)[K]>
} & { rejection?: string; replace?: boolean }

const TEST_POINTER =
    /^\/results\/tests\/(0|[1-9]\d*)(\/subtests\/(0|[1-9]\d*))*$/
const HOST_ENTRY = /^\/per_host_results\/(0|[1-9]\d*)$/

function isPositiveSafeInteger(value: string): boolean {
    return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
}

function isValidValue(field: Field, value: string): boolean {
    if (value === '') return true
    if (field === 'text') return value.length <= 4096
    if (field === 'flag') return value === '0' || value === '1'
    if (field === 'page' || field === 'id') return isPositiveSafeInteger(value)
    if (field === 'size') return PAGE_SIZE_OPTIONS.map(String).includes(value)
    return field.includes(value)
}

function decode(field: Field, value: string): string | boolean | number {
    if (field === 'text') return value
    if (field === 'flag') return value === '1'
    if (field === 'page') return Number(value || 1)
    if (field === 'size') return Number(value || DEFAULT_METRIC_SIZE)
    if (field === 'id') return Number(value || 0)
    return value || field[0]
}

function encode(field: Field, value: string | boolean | number): string {
    if (field === 'flag') return value ? '1' : ''
    if (field === 'page') return value === 1 ? '' : String(value)
    if (field === 'size')
        return value === DEFAULT_METRIC_SIZE ? '' : String(value)
    if (field === 'id') return value === 0 ? '' : String(value)
    if (field === 'text') return String(value)
    return value === field[1] ? field[1] : ''
}

// Rejected selection fields cannot activate a different result. Other valid
// view fields survive, so a stale link still opens a usable report.
function clearSelection(view: ReportView, ...messages: string[]): ReportView {
    return {
        ...view,
        ...noSelection,
        rejection: messages.filter(Boolean).join(' '),
    }
}

function readReportView(url: URL, overview: V2Overview): ReportView {
    const rejectedKeys = new Set<string>()
    const decoded: Record<string, string | boolean | number> = {}
    for (const [key, field] of Object.entries(FIELDS)) {
        const values = url.searchParams.getAll(`report_${key}`)
        const value = values[0] ?? ''
        const valid = values.length <= 1 && isValidValue(field, value)
        if (!valid) rejectedKeys.add(key)
        decoded[key] = decode(field, valid ? value : '')
    }
    const view = decoded as Omit<ReportView, 'rejection'>
    if (view.path && !TEST_POINTER.test(view.path)) rejectedKeys.add('path')
    const underPath = view.path !== '' && view.scope.startsWith(view.path)
    const entry = view.scope.slice(view.path.length)
    if (view.scope && !(underPath && HOST_ENTRY.test(entry)))
        rejectedKeys.add('scope')
    if (!!view.source !== !!view.path || !!view.source !== !!view.updated)
        rejectedKeys.add('selection')
    if (!view.source && (view.expanded || view.reasoning))
        rejectedKeys.add('selection')
    // An artifact pointer is s<summary ID> for a source document or
    // a<artifact ID> for an execution artifact.
    if (
        view.artifact &&
        (!/^[as]/.test(view.artifact) ||
            !isPositiveSafeInteger(view.artifact.slice(1)))
    ) {
        rejectedKeys.add('artifact')
        view.artifact = ''
    }
    const rejected = rejectedKeys.size
        ? `Invalid report link (${[...rejectedKeys].join(', ')}).`
        : ''
    const selectionRejected = [
        'source',
        'updated',
        'path',
        'scope',
        'selection',
    ].some((key) => {
        return rejectedKeys.has(key)
    })
    if (selectionRejected) return clearSelection(view, rejected)
    if (view.source) {
        const summary = overview.sources.find((candidate) => {
            return candidate.summary_id === view.source
        })
        if (!summary)
            return clearSelection(
                view,
                'The shared result is no longer part of this execution.',
                rejected
            )
        if (summary.updated_at !== view.updated)
            return clearSelection(
                view,
                'The results were recorded again after this link was made.',
                rejected
            )
    }
    return rejected ? { ...view, rejection: rejected } : view
}

export function reportURL(url: URL, view: ReportView): URL {
    const next = new URL(url)
    for (const [key, field] of Object.entries(FIELDS)) {
        const value = encode(field, view[key as keyof typeof FIELDS])
        if (value) next.searchParams.set(`report_${key}`, value)
        else next.searchParams.delete(`report_${key}`)
    }
    return next
}

// Updates the listed view fields, keeping the rest. replace marks a fix the
// page makes itself, preserving its history entry and any link notice, or
// showing its own rejection instead. A fix computed from basis is skipped once
// a newer view has been queued.
export type UpdateView = (
    changes: Partial<Omit<ReportView, 'replace' | 'rejection'>>,
    options?: { replace: true; rejection?: string; basis?: ReportView }
) => void

// Opening a link drops an empty value or a default such as page 1, so the
// history entry is replaced. The rewritten URL no longer holds the rejected
// fields, so a later read, such as a fragment navigation, keeps the rejection.
export function useReportView(overview: V2Overview): {
    view: ReportView
    update: UpdateView
} {
    const rejection = useRef<string | undefined>(undefined)
    const [view, setView] = useUrlSyncedState(
        function readURL() {
            const next = readReportView(new URL(window.location.href), overview)
            return { ...next, rejection: next.rejection ?? rejection.current }
        },
        function writeURL(next: ReportView) {
            const current = new URL(window.location.href)
            const url = reportURL(current, next)
            if (url.href === current.href) return
            const opened = reportURL(current, readReportView(current, overview))
            if (next.replace || opened.href === url.href)
                window.history.replaceState(null, '', url)
            else window.history.pushState(null, '', url)
        }
    )
    const update = useCallback<UpdateView>(
        function update(changes, options) {
            setView(function mergeView(previous) {
                if (options?.basis && options.basis !== previous)
                    return previous
                if (options?.replace)
                    return {
                        ...previous,
                        ...changes,
                        replace: true,
                        rejection: options.rejection ?? previous.rejection,
                    }
                return {
                    ...previous,
                    ...changes,
                    rejection: undefined,
                    replace: undefined,
                }
            })
        },
        [setView]
    )
    rejection.current = view.rejection
    return { view, update }
}

// Selects a result with its recorded generation and default scope, so a copied
// link opens the same evidence. Expanded mode stays as it is.
export function selectResult(record: TestRecord): Partial<ReportView> {
    return {
        source: record.summaryID,
        updated: record.updated,
        path: record.path,
        scope: defaultScope(record) ?? '',
        reasoning: false,
        metric_query: '',
        metric_page: 1,
    }
}

// An explicit jump clears the filters so the selected result shows.
export function jumpToResult(record: TestRecord): Partial<ReportView> {
    return { ...selectResult(record), test: '', node: '', status: '' }
}

// The view's generation was checked against the overview when it was read.
export function isSelected(record: TestRecord, view: ReportView): boolean {
    return record.summaryID === view.source && record.path === view.path
}

export const noSelection: Partial<ReportView> = {
    expanded: false,
    reasoning: false,
    source: 0,
    updated: '',
    path: '',
    scope: '',
    metric_query: '',
    metric_page: 1,
}

// The status page links a phase as #section-<name>, or #section-phase-<number>
// when the phase has no name.
function legacyAnchor(phase: V2Phase): string {
    return phase.name
        ? `section-${phase.name}`
        : `section-phase-${phase.number}`
}

function legacyLink(
    current: URL,
    overview: V2Overview
): { url: URL; notice: string | null } {
    const url = new URL(current)
    const testName = url.searchParams.get('testName')
    const testType = url.searchParams.get('testType')
    url.searchParams.delete('testName')
    url.searchParams.delete('testType')
    const currentTests = url.searchParams.getAll('report_test')
    const hasCurrentTest =
        currentTests.length === 1 &&
        currentTests[0] !== '' &&
        isValidValue('text', currentTests[0])
    if (testName && !hasCurrentTest)
        url.searchParams.set('report_test', testName)
    const fragment = decodeFragment(url.hash)
    let subject: string
    let matches: V2Phase[]
    if (fragment?.startsWith('section-')) {
        subject = 'The phase from the link'
        matches = overview.phases.filter((phase) => {
            return legacyAnchor(phase) === fragment
        })
    } else if (testType && fragment === null) {
        subject = 'The test type from the link'
        matches = overview.phases.filter((phase) => {
            return overview.sources.some((summary) => {
                return (
                    summary.phase_key === phase.key &&
                    summary.test_type === testType.toUpperCase()
                )
            })
        })
    } else return { url, notice: null }
    if (matches.length === 1) {
        url.hash = matches[0].key
        return { url, notice: null }
    }
    url.hash = ''
    const reason = matches.length
        ? `matches ${matches.length} phases`
        : 'does not match a phase in this execution'
    return {
        url,
        notice: `${subject} ${reason}. The report opens without it.`,
    }
}

// The native fragment follower captures its original target. A mapped legacy
// link must navigate to its new fragment to change that target.
export function followLegacyLink(overview: V2Overview): string | null {
    const current = new URL(window.location.href)
    const { url, notice } = legacyLink(current, overview)
    const target = url.hash
    if (target) url.hash = current.hash
    window.history.replaceState(null, '', url)
    if (target && target !== current.hash) window.location.replace(target)
    return notice
}

// The accordion reports only user toggles, so restoring it from the URL never
// writes. Nested Elements also dispatch bubbling open and close events, so only
// the accordion's own events count.
export function useAccordionField(
    view: ReportView,
    update: UpdateView,
    field: 'reasoning' | 'configuration' | 'settings'
) {
    const [element, setElement] = useState<HTMLElement | null>(null)
    useEffect(
        function listenForToggles() {
            if (!element) return undefined
            function changed(event: Event): void {
                if (event.target === element)
                    update({ [field]: event.type === 'open' })
            }
            element.addEventListener('open', changed)
            element.addEventListener('close', changed)
            return function stopListening() {
                element.removeEventListener('open', changed)
                element.removeEventListener('close', changed)
            }
        },
        [element, update, field]
    )
    return { ref: setElement, expanded: view[field] }
}
