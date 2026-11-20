// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useLayoutEffect, useRef } from 'react'
import type { ChangeEvent, CSSProperties, ReactNode } from 'react'
import { FilterBar } from './components/FilterBar'
import { SelectFilter } from './components/SelectFilter'
import { DataTable } from './components/table/DataTable'
import type { Column } from './components/table/DataTable'
import {
    FAILED_STATUSES,
    defaultRecord,
    failingHosts,
    needsAttention,
    countLabel,
    shortHostname,
    slurmNotation,
    statusTone,
} from './screen_test_v2_adapter'
import { isSelected, noSelection, selectResult } from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type { ResultRow } from './screen_test_v2_types'

const NO_RESULT = '\u2014'
const DANGER = { color: 'var(--nve-sys-support-danger-color)' }
// Native code typography reads this token with an important color rule.
export const DANGER_CODE = {
    '--nve-sys-text-color': 'var(--nve-sys-support-danger-color)',
} as CSSProperties

type Filters = Pick<ReportView, 'test' | 'node' | 'status'>

function recordShows(row: ResultRow, i: number, filters: Filters): boolean {
    return (
        (!filters.test || row.name === filters.test) &&
        (!filters.status || row.records[i].status === filters.status) &&
        (!filters.node ||
            row.members[i].some((host) => {
                return shortHostname(host) === filters.node
            }))
    )
}

// Whether the filters hide the selected record, even when another record
// keeps its row shown.
export function selectionExcluded(
    rows: ResultRow[],
    view: ReportView
): boolean {
    return rows.some((row) => {
        return row.records.some((record, i) => {
            return isSelected(record, view) && !recordShows(row, i, view)
        })
    })
}

// Matching any record shows the whole row, with counts for every record.
function rowShows(row: ResultRow, filters: Filters): boolean {
    return row.records.some((_, i) => {
        return recordShows(row, i, filters)
    })
}

export type SearchOption = { value: string; label: string }

// nve-combobox copies selected option text into its input. The empty option
// keeps inserted options from becoming an implicit selection. Avoid rewriting
// an unchanged selection while a user is typing a search.
function useFilterSelection(value: string, options: SearchOption[]) {
    const select = useRef<HTMLSelectElement>(null)
    useLayoutEffect(
        function syncFilterSelection() {
            const selected = options.some((option) => {
                return option.value === value
            })
                ? value
                : ''
            if (select.current!.value !== selected)
                select.current!.value = selected
        },
        [value, options]
    )
    return select
}

export function SearchFilter({
    label,
    testId,
    value,
    options,
    placeholder,
    required = false,
    onValueChange,
}: {
    label: string
    testId: string
    value: string
    options: SearchOption[]
    placeholder: string
    // A required choice keeps its selection when the search is cleared.
    required?: boolean
    onValueChange: (value: string) => void
}) {
    const select = useFilterSelection(value, options)
    const disabled = !options.length
    function changeFilter(event: ChangeEvent<HTMLSelectElement>): void {
        if (required && !event.target.value) {
            event.target.value = value
            return
        }
        onValueChange(event.target.value)
    }
    return (
        <nve-combobox
            data-testid={testId}
            style={{ flex: '1 1 200px', minWidth: 0, maxWidth: '400px' }}
        >
            <label>{label}</label>
            <input type="search" placeholder={placeholder} />
            <select ref={select} disabled={disabled} onChange={changeFilter}>
                <option value="" disabled></option>
                {options.map((option) => {
                    return (
                        <option key={option.value} value={option.value}>
                            {option.label}
                        </option>
                    )
                })}
            </select>
        </nve-combobox>
    )
}

function ResultsLegend() {
    return (
        <span
            data-testid="report-results-legend"
            nve-layout="row gap:md align:vertical-center"
            nve-text="body sm muted"
        >
            <span nve-layout="row gap:xs align:vertical-center">
                <nve-dot status="finished" size="sm"></nve-dot>
                PASS
            </span>
            <span nve-layout="row gap:xs align:vertical-center">
                <nve-dot status="failed" size="sm"></nve-dot>
                {FAILED_STATUSES.join(' / ')}
            </span>
            <span>{NO_RESULT} No recorded failing result</span>
        </span>
    )
}

function sortedOptions(values: Set<string>): SearchOption[] {
    return [...values].sort().map((value) => {
        return { value, label: value }
    })
}

export function ResultsToolbar({
    rows,
    view,
    update,
}: {
    rows: ResultRow[]
    view: ReportView
    update: UpdateView
}) {
    const tests = new Set(view.test ? [view.test] : [])
    const nodes = new Set(view.node ? [view.node] : [])
    const statuses = new Set(view.status ? [view.status] : [])
    const memberships = new Set<readonly string[]>()
    let shown = 0
    let total = 0
    for (const row of rows) {
        tests.add(row.name)
        for (const [i, record] of row.records.entries()) {
            statuses.add(record.status)
            memberships.add(row.members[i])
            total++
            if (recordShows(row, i, view)) shown++
        }
    }
    for (const members of memberships)
        for (const host of members) nodes.add(shortHostname(host))
    function filterSetter(key: keyof Filters) {
        return function changeFilter(value: string): void {
            update({ [key]: value })
        }
    }
    const testOptions = sortedOptions(tests)
    const nodeOptions = sortedOptions(nodes)
    const statusOptions = [...statuses].sort()
    const showing = `Showing ${shown} of ${countLabel(total, 'result')}`
    return (
        <div nve-layout="row gap:md align:space-between align:wrap">
            {/* Wide enough for the three 200px filters, so the legend wraps first. */}
            <FilterBar
                style={{
                    flex: '1 1 calc(3 * 200px + 2 * var(--nve-ref-space-md))',
                }}
            >
                <SearchFilter
                    label="Test"
                    testId="report-test-filter"
                    value={view.test}
                    options={testOptions}
                    placeholder="All tests"
                    onValueChange={filterSetter('test')}
                />
                <SearchFilter
                    label="Node"
                    testId="report-node-filter"
                    value={view.node}
                    options={nodeOptions}
                    placeholder="All nodes"
                    onValueChange={filterSetter('node')}
                />
                <SelectFilter
                    label="Status"
                    testId="report-status-filter"
                    value={view.status}
                    options={statusOptions}
                    placeholder="All statuses"
                    onValueChange={filterSetter('status')}
                />
            </FilterBar>
            <ResultsLegend />
            {shown < total && (
                <span data-testid="report-results-shown" nve-text="body sm">
                    {showing}
                </span>
            )}
        </div>
    )
}

// Without failing-host evidence, list the summary group once even if the
// test repeats.
function failingCell(row: ResultRow): ReactNode {
    const failed = row.records.filter((record) => {
        return needsAttention(record.status)
    })
    if (!failed.length) return <span nve-text="muted">{NO_RESULT}</span>
    const nodes = new Set(failed.flatMap(failingHosts))
    const shared = new Map<number, Set<string>>()
    for (const [i, record] of row.records.entries()) {
        if (!needsAttention(record.status) || failingHosts(record).length)
            continue
        const hosts = shared.get(record.summaryID) ?? new Set<string>()
        for (const host of row.members[i]) hosts.add(host)
        shared.set(record.summaryID, hosts)
    }
    return (
        <span nve-layout="column gap:xs">
            {nodes.size > 0 && (
                <>
                    <code nve-text="code" style={DANGER_CODE}>
                        {slurmNotation([...nodes])}
                    </code>
                    <span nve-text="body sm muted">
                        {countLabel(nodes.size, 'failing node')}
                    </span>
                </>
            )}
            {shared.size > 0 && (
                <>
                    <span nve-text="body sm" style={DANGER}>
                        {countLabel(shared.size, 'failing group')}
                    </span>
                    {[...shared].map(([summaryID, hosts]) => {
                        const membership = hosts.size
                            ? slurmNotation([...hosts])
                            : 'membership not recorded'
                        return (
                            <span key={summaryID} nve-text="body sm">
                                <code nve-text="code">{membership}</code>
                                {` · summary #${summaryID}`}
                            </span>
                        )
                    })}
                    <span nve-text="body sm muted">
                        Host attribution unavailable
                    </span>
                </>
            )}
        </span>
    )
}

function renderTest(row: ResultRow): ReactNode {
    const contexts = row.records.reduce((count, record) => {
        return count + record.contextEntries.length
    }, 0)
    let detail = countLabel(row.records.length, 'summary result')
    if (contexts > 0) detail += ` · ${contexts} pair / labeled contexts`
    if (row.parentName !== null) detail += ` · Subtest of ${row.parentName}`
    return (
        <span
            nve-layout="column gap:xs"
            style={{
                whiteSpace: 'normal',
                overflowWrap: 'anywhere',
                width: '100%',
                textAlign: 'left',
            }}
        >
            <strong nve-text="body semibold">{row.name}</strong>
            <span nve-text="body sm muted">{detail}</span>
        </span>
    )
}

function renderOutcome(row: ResultRow): ReactNode {
    const failed = row.records.filter((record) => {
        return needsAttention(record.status)
    })
    const passed = row.records.filter((record) => {
        return record.status === 'PASS'
    })
    const statuses = new Set(
        (failed.length ? failed : row.records).map((record) => {
            return record.status
        })
    )
    return (
        <span nve-layout="column gap:xs">
            <span nve-layout="row gap:xs align:wrap">
                {[...statuses].map((status) => {
                    return (
                        <nve-badge
                            key={status}
                            status={statusTone(status)}
                            container="flat"
                        >
                            {status}
                        </nve-badge>
                    )
                })}
            </span>
            {row.records.length > 1 && (
                <span nve-text="body sm muted">
                    {passed.length} / {row.records.length} passed
                </span>
            )}
            {row.pendingSummaries > 0 && (
                <span nve-text="body sm muted">
                    {countLabel(row.pendingSummaries, 'summary')} loading
                </span>
            )}
            {row.unavailableSummaries > 0 && (
                <span nve-text="body sm muted">
                    {countLabel(row.unavailableSummaries, 'summary')}{' '}
                    unavailable
                </span>
            )}
        </span>
    )
}

function renderScope(row: ResultRow): ReactNode {
    const hosts = new Set([...new Set(row.members)].flat())
    if (!hosts.size) return 'Not recorded'
    const perHost = row.records.filter((record) => {
        return record.nodeEntries.length > 0
    }).length
    let label = `${countLabel(hosts.size, 'node')} · shared and per-host results`
    if (perHost === row.records.length)
        label = `${countLabel(hosts.size, 'node')} with recorded host results`
    else if (!perHost)
        label = `${countLabel(hosts.size, 'phase participant')} · shared result`
    return (
        <span nve-layout="column gap:xs">
            <code nve-text="code">{slurmNotation([...hosts])}</code>
            <span nve-text="body sm muted">{label}</span>
        </span>
    )
}

const RESULT_COLUMNS: Column<ResultRow>[] = [
    {
        id: 'test',
        header: 'Test',
        render: renderTest,
    },
    {
        id: 'outcome',
        header: 'Outcome',
        render: renderOutcome,
    },
    {
        id: 'scope',
        header: 'Node scope',
        render: renderScope,
    },
    {
        id: 'failing',
        header: 'Failing nodes / groups',
        render: failingCell,
    },
]

export function PhaseTable({
    rows,
    view,
    update,
}: {
    rows: ResultRow[]
    view: ReportView
    update: UpdateView
}) {
    if (!rows.length) return null
    const visible = rows.filter((row) => {
        return rowShows(row, view)
    })
    if (!visible.length)
        return <p nve-text="body muted">No results match these filters.</p>
    const open = visible.find((row) => {
        return row.records.some((record, i) => {
            return isSelected(record, view) && recordShows(row, i, view)
        })
    })
    function toggleRow(row: ResultRow): void {
        const changes =
            row === open
                ? noSelection
                : selectResult(
                      defaultRecord(row, function shownRecord(i) {
                          return recordShows(row, i, view)
                      })
                  )
        update(changes)
    }
    function rowActionLabel(row: ResultRow): string {
        const action = row === open ? 'Close' : 'Open'
        return `${action} ${row.name} results`
    }
    return (
        <DataTable
            columns={RESULT_COLUMNS}
            rows={visible}
            rowKey={function rowKey(row) {
                return row.key
            }}
            testId="report-results"
            pagination={false}
            selectedRowKey={open?.key}
            onRowActivate={toggleRow}
            rowActionLabel={rowActionLabel}
        />
    )
}
