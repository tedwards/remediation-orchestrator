// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import {
    countLabel,
    needsAttention,
    nodeChoices,
    phaseTitle,
    pointerLabel,
    resultRows,
    slurmNotation,
    statusTone,
} from './screen_test_v2_adapter'
import { ReportMetrics } from './screen_test_v2_metrics'
import { PrismDecision } from './screen_test_v2_prism'
import { ReportResults } from './screen_test_v2_results'
import { SearchFilter, selectionExcluded } from './screen_test_v2_rows'
import type { SearchOption } from './screen_test_v2_rows'
import type { CorrectionOwner, useSummaries } from './screen_test_v2_summaries'
import {
    isSelected,
    jumpToResult,
    noSelection,
    reportURL,
    selectResult,
} from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type {
    NodeChoice,
    RawTest,
    ResultRow,
    SummaryState,
    LoadedSummary,
    TestRecord,
    V2Overview,
    V2Category,
} from './screen_test_v2_types'

// Reserve room for the layout's page header, environment stripe and main
// padding when sizing a drawer in the report's main scroller.
const DRAWER_VIEWPORT_HEIGHT = 'calc(100dvh - 8rem)'

type Selection = {
    summary: LoadedSummary
    row: ResultRow
    record: TestRecord
    view: ReportView
    update: UpdateView
    // All per-host entries across the row's records.
    entries: NodeChoice[]
    choice?: NodeChoice
}

// An explicit choice keeps its evidence open: filters stay unless they would
// hide the chosen record, and then clear as a Need Attention choice does.
function chooseScope(
    { row, view }: Selection,
    record: TestRecord,
    scope: string
): Partial<ReportView> {
    const next = { ...selectResult(record), scope }
    return selectionExcluded([row], { ...view, ...next })
        ? { ...jumpToResult(record), scope }
        : next
}

// The whole report view with this summary's file selected, opened at Artifacts.
// A plain link keeps Back, new-tab and copied links on the browser's own terms.
function sourceLink(view: ReportView, summaryID: number): string {
    const url = reportURL(new URL(window.location.href), {
        ...view,
        artifact: `s${summaryID}`,
    })
    url.hash = 'artifacts'
    return url.href
}

function StatusBadge({ status }: { status: string }) {
    return <nve-badge status={statusTone(status)}>{status}</nve-badge>
}

// The open row's action button. The grid row exposes selection only as a
// custom state, and it is read before a close clears the selection.
function openTrigger(list: RefObject<HTMLElement | null>): HTMLElement | null {
    return (
        list.current?.querySelector<HTMLElement>(
            'nve-grid-row:state(selected) nve-button'
        ) ?? null
    )
}

// React commits before the grid re-renders its row, so focus waits for the row.
async function returnFocus(trigger: HTMLElement | null): Promise<void> {
    const row = trigger?.closest('nve-grid-row') as
        (HTMLElement & { updateComplete?: Promise<unknown> }) | null
    await row?.updateComplete
    trigger?.focus()
}

type ScopeSelection = Selection & {
    onScopeChange: (record: TestRecord, scope: string) => void
}

function NodeModes({
    attention,
    total,
    showAll,
    update,
}: {
    attention: number
    total: number
    showAll: boolean
    update: UpdateView
}) {
    return (
        <span nve-layout="row gap:sm align:wrap">
            <nve-button
                size="sm"
                container="inline"
                data-testid="report-node-mode"
                pressed={!showAll}
                disabled={!attention || undefined}
                onClick={function showAttention() {
                    update({ nodes: 'attention' })
                }}
            >
                Needs attention · {attention}
            </nve-button>
            <nve-button
                size="sm"
                container="inline"
                data-testid="report-node-mode"
                pressed={showAll}
                onClick={function showAllNodes() {
                    update({ nodes: 'all' })
                }}
            >
                All node results · {total}
            </nve-button>
        </span>
    )
}

function NodeChoiceButton({
    choice,
    selected,
    duplicate,
    onScopeChange,
}: {
    choice: NodeChoice
    selected: boolean
    duplicate: boolean
    onScopeChange: ScopeSelection['onScopeChange']
}) {
    const summary = duplicate
        ? `summary #${choice.record.summaryID} · ${pointerLabel(choice.scopePath)} `
        : ''
    return (
        <nve-button
            data-testid="report-node-choice"
            size="sm"
            container="flat"
            pressed={selected}
            onClick={function chooseNode() {
                onScopeChange(choice.record, choice.scopePath)
            }}
        >
            <span nve-text="code">{choice.entry.hostname}</span> {summary}
            <StatusBadge status={choice.entry.status} />
        </nve-button>
    )
}

function NodeSection(selection: ScopeSelection) {
    const { record, view, update, onScopeChange } = selection
    const nodes = selection.entries
    const attention = nodes.filter((choice) => {
        return needsAttention(choice.entry.status)
    })
    const showAll = view.nodes === 'all' || !attention.length
    const visible = showAll ? nodes : attention
    const current = nodes.find((choice) => {
        return (
            isSelected(choice.record, view) && choice.scopePath === view.scope
        )
    })
    const counts = new Map<string, number>()
    for (const { entry } of nodes)
        counts.set(entry.hostname, (counts.get(entry.hostname) ?? 0) + 1)
    const countText = `${countLabel(counts.size, 'node')} · ${attention.length} ${attention.length === 1 ? 'result needs' : 'results need'} attention`
    return (
        <section
            aria-label="Nodes in this test"
            nve-layout="column gap:sm pad:sm"
            style={{
                background: 'var(--nve-sys-layer-container-accent-background)',
                borderRadius: 'var(--nve-ref-border-radius-md)',
            }}
        >
            <div nve-layout="row gap:sm align:space-between align:wrap">
                <h4 nve-text="heading xs" tabIndex={-1}>
                    Nodes in this test
                </h4>
                <span nve-text="body sm muted">{countText}</span>
            </div>
            <NodeModes
                attention={attention.length}
                total={nodes.length}
                showAll={showAll}
                update={update}
            />
            <span nve-layout="row gap:xs align:wrap">
                {visible.map((choice) => {
                    const duplicate =
                        (counts.get(choice.entry.hostname) ?? 0) > 1
                    return (
                        <NodeChoiceButton
                            key={`${choice.record.summaryID} ${choice.scopePath}`}
                            choice={choice}
                            selected={choice === current}
                            duplicate={duplicate}
                            onScopeChange={onScopeChange}
                        />
                    )
                })}
            </span>
            {current && !visible.includes(current) && (
                <span nve-text="body sm">
                    Viewing {current.entry.hostname}. Select All node results to
                    see every node.
                </span>
            )}
            {view.scope && (
                <nve-button
                    data-testid="report-whole-result"
                    size="sm"
                    container="inline"
                    onClick={function chooseWholeResult() {
                        onScopeChange(record, '')
                    }}
                >
                    View whole result
                </nve-button>
            )}
        </section>
    )
}

function pickerChoices({ row, entries }: Selection): (SearchOption & {
    record: TestRecord
    scope: string
})[] {
    const byRecord = new Map<TestRecord, NodeChoice[]>()
    for (const choice of entries) {
        const list = byRecord.get(choice.record) ?? []
        list.push(choice)
        byRecord.set(choice.record, list)
    }
    const choices = row.records.flatMap((record, k) => {
        const suffix = row.records.length > 1 ? ` · result ${k + 1}` : ''
        const whole = {
            value: `${record.summaryID} ${record.path}`,
            label: `Whole result · ${record.status}${suffix}`,
            record,
            scope: '',
            ordinal: 0,
        }
        const own = (byRecord.get(record) ?? []).map((choice, j) => {
            const { hostname, status } = choice.entry
            let kind = ''
            if (choice.kind === 'pair') kind = ' · pair'
            if (choice.kind === 'context') kind = ' · labeled context'
            return {
                value: `${record.summaryID} ${choice.scopePath}`,
                label: `${hostname} · ${status}${kind}${suffix}`,
                record,
                scope: choice.scopePath,
                ordinal: j + 1,
            }
        })
        return [whole, ...own]
    })
    const counts = new Map<string, number>()
    for (const { label } of choices)
        counts.set(label, (counts.get(label) ?? 0) + 1)
    return choices.map(({ ordinal, ...choice }) => {
        return ordinal && (counts.get(choice.label) ?? 0) > 1
            ? { ...choice, label: `${choice.label} · entry ${ordinal}` }
            : choice
    })
}

function ContextPicker(selection: ScopeSelection) {
    const { view, onScopeChange } = selection
    const choices = pickerChoices(selection)
    if (choices.length < 2) return null
    const selected = choices.find((choice) => {
        return isSelected(choice.record, view) && choice.scope === view.scope
    })
    function chooseContext(value: string): void {
        const choice = choices.find((item) => {
            return item.value === value
        })
        if (!choice) throw new Error('Unknown evidence choice.')
        onScopeChange(choice.record, choice.scope)
    }
    return (
        <div nve-layout="row" style={{ width: '100%' }}>
            <SearchFilter
                label={`Choose result, node or pair · ${choices.length} recorded choices`}
                testId="report-context-picker"
                value={selected?.value ?? ''}
                options={choices}
                placeholder="Search recorded names"
                required
                onValueChange={chooseContext}
            />
        </div>
    )
}

function ScopeHeading({ row, record, choice }: Selection) {
    if (choice) {
        const kind =
            choice.kind === 'node' ? 'Node result' : 'Pair / labeled context'
        return (
            <span nve-layout="row gap:sm align:vertical-center align:wrap">
                <strong>{kind}</strong>
                <code nve-text="code">{choice.entry.hostname}</code>
                <StatusBadge status={choice.entry.status} />
            </span>
        )
    }
    const shared = !record.nodeEntries.length
    const heading = shared ? 'Shared result' : 'Whole result'
    const members =
        slurmNotation(row.members[row.records.indexOf(record)]) ||
        'Not recorded'
    const contextCount = record.contextEntries.length
    const sharedNote = contextCount
        ? `Phase participants. ${countLabel(contextCount, 'pair / labeled context')} recorded.`
        : 'Phase participants. No individual verdicts are recorded.'
    return (
        <span nve-layout="column gap:xs">
            <strong>{heading}</strong>
            <code nve-text="code">{members}</code>
            {shared && sharedNote}
        </span>
    )
}

function ErrorObject({ error }: { error: RawTest['error'] }) {
    if (!error)
        return (
            <span nve-text="body sm">
                <strong>Recorded error object</strong> Not recorded
            </span>
        )
    return (
        <nve-accordion behavior-expand>
            <nve-accordion-header data-testid="report-evidence-error">
                Recorded error object
            </nve-accordion-header>
            <nve-accordion-content>
                <nve-codeblock
                    language="json"
                    code={JSON.stringify(error, null, 2)}
                />
            </nve-accordion-content>
        </nve-accordion>
    )
}

function Evidence({
    sourceName,
    categories,
    corrections,
    ...selection
}: ScopeSelection & {
    sourceName: string
    categories: V2Category[]
    corrections: CorrectionOwner
}) {
    const { row, record, entries, choice, view, update } = selection
    const { test } = record
    // Shared results and labeled contexts keep every scope in the picker.
    const showNodeButtons =
        entries.length >= 2 &&
        row.records.every((item) => {
            return item.nodeEntries.length > 0
        }) &&
        entries.every((item) => {
            return item.kind === 'node'
        })
    const { producer } = selection.summary.results
    // A scoped entry shows only its own message, never the whole test's.
    const message = choice
        ? choice.entry.message
        : (test.message ?? test.error?.message)
    const status = choice?.entry.status ?? record.status
    const messageHeading = needsAttention(status)
        ? 'Recorded failure evidence'
        : 'Recorded message'
    const tags =
        test.tags === undefined ? 'Not recorded' : JSON.stringify(test.tags)
    const pointer = pointerLabel(choice?.scopePath ?? record.path)
    const producerText = producer
        ? ` · Producer ${producer.name} ${producer.version}`
        : ''
    return (
        <div nve-layout="column gap:lg pad-y:sm pad-x:md">
            {!showNodeButtons && <ContextPicker {...selection} />}
            <nve-card>
                <nve-card-content>
                    <div
                        data-testid="report-evidence-decision"
                        nve-layout="column gap:sm"
                    >
                        <ScopeHeading {...selection} />
                        <strong>{messageHeading}</strong>
                        <p nve-text="body" style={{ whiteSpace: 'pre-wrap' }}>
                            {message ?? 'Not recorded'}
                        </p>
                        <PrismDecision
                            {...selection}
                            categories={categories}
                            corrections={corrections}
                        />
                    </div>
                </nve-card-content>
            </nve-card>
            {showNodeButtons && <NodeSection {...selection} />}
            <span nve-text="body sm">
                <strong>Recorded tags</strong> {tags}
            </span>
            <ErrorObject error={test.error} />
            <ReportMetrics
                summary={selection.summary}
                record={record}
                choice={choice}
                view={view}
                update={update}
            />
            <span data-testid="report-evidence-source" nve-text="body sm">
                <nve-button container="inline" size="sm">
                    <a href={sourceLink(view, record.summaryID)}>
                        Source {sourceName}
                    </a>
                </nve-button>{' '}
                summary #{record.summaryID} · {pointer}
                {producerText}
            </span>
        </div>
    )
}

function useDrawerClose(
    panel: RefObject<HTMLElement | null>,
    list: RefObject<HTMLElement | null>,
    update: UpdateView
): void {
    useEffect(
        function listenForClose() {
            const current = panel.current
            if (!current) throw new Error('Selected result panel is missing.')
            const element: HTMLElement = current
            function close(): void {
                const trigger = openTrigger(list)
                update(noSelection)
                void returnFocus(trigger)
            }
            // Nested Elements such as the error object accordion dispatch
            // bubbling close events, so only the panel's own close dismisses it.
            function onPanelClose(event: Event): void {
                if (event.target === element) close()
            }
            // Escape closes the drawer on keyup, not keydown. The results grid
            // focuses its active cell on the Escape keyup, so closing on
            // keydown would let that keyup take focus off the row.
            function escape(event: KeyboardEvent): void {
                if (event.key !== 'Escape' || event.defaultPrevented) return
                // Focus in the drawer, on its row's action, or on an ancestor
                // such as the body after a click on drawer text counts. A
                // filter does not.
                const focused = document.activeElement ?? document.body
                if (
                    !element.contains(focused) &&
                    !focused.contains(element) &&
                    !openTrigger(list)?.contains(focused)
                )
                    return
                if (
                    focused.closest('nve-select, nve-combobox, select') ||
                    document.querySelector(':popover-open')
                )
                    return
                close()
            }
            element.addEventListener('close', onPanelClose)
            document.addEventListener('keyup', escape)
            return function stopListening() {
                element.removeEventListener('close', onPanelClose)
                document.removeEventListener('keyup', escape)
            }
        },
        [panel, list, update]
    )
}

function useScopeSelection(
    panel: RefObject<HTMLElement | null>,
    selection: Selection
) {
    const { view, update } = selection
    const scopeFocus = useRef(false)
    function changeScope(next: TestRecord, scope: string): void {
        scopeFocus.current = !isSelected(next, view) || scope !== view.scope
        update(chooseScope(selection, next, scope))
    }
    useEffect(
        function focusSelectedScope() {
            if (!scopeFocus.current) return
            scopeFocus.current = false
            let cancelled = false
            async function focusScope(): Promise<void> {
                const picker = panel.current?.querySelector<
                    HTMLElement & { updateComplete?: Promise<unknown> }
                >('[data-testid="report-context-picker"]')
                // A new native combobox must initialize before its input can focus.
                await picker?.updateComplete
                if (cancelled) return
                const target =
                    picker?.querySelector<HTMLElement>('input') ??
                    panel.current?.querySelector<HTMLElement>(
                        '[data-testid="report-node-choice"][pressed]'
                    ) ??
                    panel.current?.querySelector<HTMLElement>(
                        '[aria-label="Nodes in this test"] h4'
                    )
                if (!target)
                    throw new Error('Selected scope focus target is missing.')
                target.focus()
            }
            void focusScope()
            return function cancelFocus() {
                cancelled = true
            }
        },
        [panel, view.source, view.path, view.scope]
    )
    return changeScope
}

function ResultDrawer({
    overview,
    list,
    corrections,
    ...selection
}: Selection & {
    overview: V2Overview
    list: RefObject<HTMLElement | null>
    corrections: CorrectionOwner
}) {
    const { record, view, update } = selection
    const panel = useRef<HTMLElement>(null)
    const changeScope = useScopeSelection(panel, selection)
    useDrawerClose(panel, list, update)
    const stored = overview.sources.find((summary) => {
        return summary.summary_id === record.summaryID
    })
    if (!stored) throw new Error('Selected summary is not in the overview.')
    const phase = overview.phases.find((item) => {
        return item.key === stored.phase_key
    })
    const phasePrefix = phase ? `${phaseTitle(phase)} · ` : ''
    const position = selection.summary.records.indexOf(record) + 1
    const overridden =
        record.analysis?.overridden && record.status !== record.test.status
    const expandLabel = view.expanded ? 'Back to results' : 'Expand evidence'
    // nve-panel neither scrolls nor lets its body shrink, so a bounded panel
    // scrolls its body instead.
    const contentStyle: Record<string, string | number> | undefined =
        view.expanded
            ? undefined
            : { flex: '1 1 0', minHeight: 0, overflow: 'auto' }
    return (
        <nve-panel
            ref={panel}
            expanded
            closable
            side="right"
            style={{
                height: '100%',
                border: 'var(--nve-ref-border-width-md) solid var(--nve-ref-border-color-emphasis)',
                borderRadius: 'var(--nve-ref-border-radius-md)',
            }}
        >
            <nve-panel-header data-testid="report-selected-header">
                <div slot="title" nve-layout="column gap:xs">
                    <span nve-text="body sm medium muted">Selected result</span>
                    <h3 nve-text="heading sm">{record.test.test_name}</h3>
                    <span nve-text="body sm muted">
                        {phasePrefix}summary #{record.summaryID} · summary
                        result {position}
                    </span>
                    <span nve-layout="row gap:sm align:vertical-center align:wrap">
                        <StatusBadge status={record.status} />
                        {overridden && (
                            <>
                                <nve-badge status="accent" container="flat">
                                    Overridden
                                </nve-badge>
                                <span nve-text="body sm muted">
                                    Producer verdict: {record.test.status}
                                </span>
                            </>
                        )}
                        <nve-button
                            container="inline"
                            size="sm"
                            onClick={function toggleExpanded() {
                                update({ expanded: !view.expanded })
                            }}
                        >
                            {expandLabel}
                        </nve-button>
                    </span>
                </div>
            </nve-panel-header>
            {/* Another result opens with its evidence scrolled to the top. */}
            <nve-panel-content
                key={`${view.source} ${view.path}`}
                style={contentStyle}
            >
                <Evidence
                    {...selection}
                    sourceName={stored.name}
                    categories={overview.categories}
                    corrections={corrections}
                    onScopeChange={changeScope}
                />
            </nve-panel-content>
        </nve-panel>
    )
}

type SelectedResult = {
    entries: NodeChoice[]
    row: ResultRow
    record: TestRecord
    choice: NodeChoice | undefined
    summary: LoadedSummary
}

// A selection the document lacks, or one the filters hide, closes. A newer
// view queued first, such as a Need Attention jump, wins.
function useSelectedResult(
    rows: ResultRow[],
    states: ReadonlyMap<number, SummaryState>,
    view: ReportView,
    update: UpdateView
): SelectedResult | null {
    const row = rows.find((item) => {
        return item.records.some((record) => {
            return isSelected(record, view)
        })
    })
    const record = row?.records.find((item) => {
        return isSelected(item, view)
    })
    const entries = useMemo(
        function rowChoices() {
            return row ? nodeChoices(row) : []
        },
        [row]
    )
    const choice =
        row && view.scope
            ? entries.find((item) => {
                  return (
                      isSelected(item.record, view) &&
                      item.scopePath === view.scope
                  )
              })
            : undefined
    const selectedState = states.get(view.source)
    const missing =
        selectedState?.kind === 'loaded' &&
        (!record || (!!view.scope && !choice))
    const excluded = row ? selectionExcluded([row], view) : false
    useEffect(
        function closeInvalidSelection() {
            if (missing)
                update(noSelection, {
                    replace: true,
                    rejection:
                        'The selected result is not present in the recorded document.',
                    basis: view,
                })
            else if (excluded)
                update(noSelection, { replace: true, basis: view })
        },
        [missing, excluded, view, update]
    )
    if (!row || !record || missing || excluded) return null
    if (selectedState?.kind !== 'loaded') return null
    return { row, record, entries, choice, summary: selectedState }
}

// Beside the list, the drawer may grow to the list's height before its body
// scrolls. Stacked below the list, it stays one viewport tall (null).
function useDrawerAllowance(
    list: RefObject<HTMLElement | null>,
    drawer: RefObject<HTMLElement | null>,
    open: boolean,
    expanded: boolean
): number | null {
    const [allowance, setAllowance] = useState<number | null>(null)
    useEffect(
        function observeListHeight() {
            const results = list.current
            const section = drawer.current
            if (!results || !section) return undefined
            const observer = new ResizeObserver(function measure() {
                const beside =
                    section.getBoundingClientRect().top <
                    results.getBoundingClientRect().bottom - 1
                setAllowance(beside ? results.offsetHeight : null)
            })
            observer.observe(results)
            return function stopObserving() {
                observer.disconnect()
            }
        },
        [list, drawer, open, expanded]
    )
    return allowance
}

// A result opens with its header in view. Stacked below the list, or expanded
// with the list hidden, the drawer scrolls to its top. Beside a long list the
// drawer starts at the list's top once its allowance settles, so it scrolls
// when that top is above the visible main.
function useRevealDrawer(
    list: RefObject<HTMLElement | null>,
    drawer: RefObject<HTMLElement | null>,
    view: ReportView,
    open: boolean,
    allowance: number | null
): void {
    useEffect(
        function revealDrawer() {
            const section = drawer.current
            const results = list.current
            const scroller = section?.closest('main')
            if (!section || !results || !scroller) return
            const top = section.getBoundingClientRect().top
            if (
                view.expanded ||
                top >= results.getBoundingClientRect().bottom - 1 ||
                top < scroller.getBoundingClientRect().top - 1
            )
                section.scrollIntoView({ block: 'start' })
        },
        [list, drawer, open, view.source, view.path, view.expanded, allowance]
    )
}

function drawerStyle(
    expanded: boolean,
    allowance: number | null
): CSSProperties | undefined {
    if (expanded) return undefined
    const height =
        allowance === null
            ? DRAWER_VIEWPORT_HEIGHT
            : `max(${allowance}px, ${DRAWER_VIEWPORT_HEIGHT})`
    return { position: 'sticky', top: 0, alignSelf: 'start', height }
}

export function ResultsWorkspace({
    overview,
    summaryLoader,
    view,
    update,
}: {
    overview: V2Overview
    summaryLoader: ReturnType<typeof useSummaries>
    view: ReportView
    update: UpdateView
}) {
    const { states } = summaryLoader
    const rows = useMemo(
        function loadedResultRows() {
            return resultRows(overview, states)
        },
        [overview, states]
    )
    const list = useRef<HTMLDivElement>(null)
    const drawer = useRef<HTMLElement>(null)
    const selected = useSelectedResult(rows, states, view, update)
    const open = selected !== null
    const allowance = useDrawerAllowance(list, drawer, open, view.expanded)
    useRevealDrawer(list, drawer, view, open, allowance)
    const listLayout = open ? 'span:12 @xl|span:5' : 'span:12'
    const drawerLayout = view.expanded ? 'span:12' : 'span:12 @xl|span:7'
    return (
        <div nve-layout="grid gap:lg">
            <div
                ref={list}
                hidden={open && view.expanded}
                nve-layout={listLayout}
                style={{ alignSelf: 'start' }}
            >
                <ReportResults
                    overview={overview}
                    rows={rows}
                    summaryLoader={summaryLoader}
                    view={view}
                    update={update}
                />
            </div>
            {selected && (
                <section
                    ref={drawer}
                    aria-label="Selected result details"
                    nve-layout={drawerLayout}
                    style={drawerStyle(view.expanded, allowance)}
                >
                    <ResultDrawer
                        overview={overview}
                        list={list}
                        {...selected}
                        corrections={summaryLoader.corrections}
                        view={view}
                        update={update}
                    />
                </section>
            )}
        </div>
    )
}
