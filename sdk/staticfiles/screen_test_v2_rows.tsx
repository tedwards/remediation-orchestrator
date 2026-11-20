// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useLayoutEffect, useRef } from 'react'
import type { ChangeEvent, CSSProperties, ReactNode } from 'react'
import { FilterBar } from './components/FilterBar'
import { SelectFilter } from './components/SelectFilter'
import { DataTable } from './components/table/DataTable'
import type { Column } from './components/table/DataTable'
import type {
    ResultFilters,
    ResultRowView,
    ResultsToolbarView,
    PhaseTableView,
} from './screen_test_v2_adapter'

const DANGER = { color: 'var(--nve-sys-support-danger-color)' }
// Native code typography reads this token with an important color rule.
export const DANGER_CODE = {
    '--nve-sys-text-color': 'var(--nve-sys-support-danger-color)',
} as CSSProperties

// nve-combobox copies selected option text into its input. The empty option
// keeps inserted options from becoming an implicit selection. Avoid rewriting
// an unchanged selection while a user is typing a search.
function useFilterSelection(value: string, options: string[]) {
    const select = useRef<HTMLSelectElement>(null)
    useLayoutEffect(
        function syncFilterSelection() {
            const selected = options.includes(value) ? value : ''
            if (select.current!.value !== selected)
                select.current!.value = selected
        },
        [value, options]
    )
    return select
}

function SearchFilter({
    label,
    testId,
    value,
    options,
    placeholder,
    onValueChange,
}: {
    label: string
    testId: string
    value: string
    options: string[]
    placeholder: string
    onValueChange: (value: string) => void
}) {
    const select = useFilterSelection(value, options)
    const disabled = !options.length
    function changeFilter(event: ChangeEvent<HTMLSelectElement>): void {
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
                        <option key={option} value={option}>
                            {option}
                        </option>
                    )
                })}
            </select>
        </nve-combobox>
    )
}

function ResultsLegend({ statuses }: { statuses: string }) {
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
                {statuses}
            </span>
            <span nve-layout="row gap:xs align:vertical-center">
                <nve-icon name="minus" size="sm" aria-hidden="true"></nve-icon>
                No recorded failing result
            </span>
        </span>
    )
}

export function ResultsToolbar({
    view,
    onFilterChange,
}: {
    view: ResultsToolbarView
    onFilterChange: (key: keyof ResultFilters, value: string) => void
}) {
    function filterSetter(key: keyof ResultFilters) {
        return function changeFilter(value: string): void {
            onFilterChange(key, value)
        }
    }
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
                    value={view.filters.test.value}
                    options={view.filters.test.options}
                    placeholder="All tests"
                    onValueChange={filterSetter('test')}
                />
                <SearchFilter
                    label="Node"
                    testId="report-node-filter"
                    value={view.filters.node.value}
                    options={view.filters.node.options}
                    placeholder="All nodes"
                    onValueChange={filterSetter('node')}
                />
                <SelectFilter
                    label="Status"
                    testId="report-status-filter"
                    value={view.filters.status.value}
                    options={view.filters.status.options}
                    placeholder="All statuses"
                    onValueChange={filterSetter('status')}
                />
            </FilterBar>
            <ResultsLegend statuses={view.failureStatuses} />
            {view.showing && (
                <span data-testid="report-results-shown" nve-text="body sm">
                    {view.showing}
                </span>
            )}
        </div>
    )
}

function renderTest(row: ResultRowView): ReactNode {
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
            <span nve-text="body sm muted">{row.detail}</span>
        </span>
    )
}

function renderOutcome(row: ResultRowView): ReactNode {
    return (
        <span nve-layout="column gap:xs">
            <span nve-layout="row gap:xs align:wrap">
                {row.outcomes.map((outcome) => {
                    return (
                        <nve-badge
                            key={outcome.text}
                            status={outcome.tone}
                            container="flat"
                        >
                            {outcome.text}
                        </nve-badge>
                    )
                })}
            </span>
            {row.passed && <span nve-text="body sm muted">{row.passed}</span>}
            {row.pending && <span nve-text="body sm muted">{row.pending}</span>}
            {row.unavailable && (
                <span nve-text="body sm muted">{row.unavailable}</span>
            )}
        </span>
    )
}

function renderScope(row: ResultRowView): ReactNode {
    return (
        <span nve-layout="column gap:xs">
            {row.scope.members && (
                <code nve-text="code">{row.scope.members}</code>
            )}
            <span nve-text="body sm muted">{row.scope.label}</span>
        </span>
    )
}

function failingCell(row: ResultRowView): ReactNode {
    if (!row.failing.nodeCount && !row.failing.groupCount)
        return (
            <nve-icon
                name="minus"
                size="sm"
                aria-label="No recorded failing result"
            ></nve-icon>
        )
    return (
        <span nve-layout="column gap:xs">
            {row.failing.nodeCount && (
                <>
                    <code nve-text="code" style={DANGER_CODE}>
                        {row.failing.nodes}
                    </code>
                    <span nve-text="body sm muted">
                        {row.failing.nodeCount}
                    </span>
                </>
            )}
            {row.failing.groupCount && (
                <>
                    <span nve-text="body sm" style={DANGER}>
                        {row.failing.groupCount}
                    </span>
                    {row.failing.groups.map((group) => {
                        return (
                            <span key={group.summaryID} nve-text="body sm">
                                <code nve-text="code">{group.membership}</code>
                                {group.summary}
                            </span>
                        )
                    })}
                    <span nve-text="body sm muted">{row.failing.note}</span>
                </>
            )}
        </span>
    )
}

const RESULT_COLUMNS: Column<ResultRowView>[] = [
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
    view,
    onRowActivate,
}: {
    view: PhaseTableView
    onRowActivate: (row: ResultRowView) => void
}) {
    if (!view.hasResults) return null
    if (view.emptyMessage)
        return <p nve-text="body muted">{view.emptyMessage}</p>
    return (
        <DataTable
            columns={RESULT_COLUMNS}
            rows={view.rows}
            rowKey={function rowKey(row) {
                return row.key
            }}
            testId="report-results"
            pagination={false}
            selectedRowKey={view.selectedRowKey}
            onRowActivate={onRowActivate}
            rowActionLabel={function rowActionLabel(row) {
                return row.actionLabel
            }}
        />
    )
}
