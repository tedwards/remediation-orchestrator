// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { StrictMode, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { useAbortableFetch } from './components/useAbortableFetch'
import { announceContentLoaded } from './fragment_target_page'
import { countLabel, headerFacts } from './screen_test_v2_adapter'
import type { HeaderFacts, Verdict } from './screen_test_v2_adapter'
import { readOverview } from './screen_test_v2_api'
import { NeedAttention } from './screen_test_v2_attention'
import { ResultsWorkspace } from './screen_test_v2_drawer'
import { ReportArtifacts, ReportConfiguration } from './screen_test_v2_files'
import { SummaryNotice, useSummaries } from './screen_test_v2_summaries'
import { followLegacyLink, useReportView } from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type { ReportBootstrap, V2Overview } from './screen_test_v2_types'

const SECTIONS = [
    { id: 'results', title: 'Results' },
    { id: 'artifacts', title: 'Artifacts' },
    { id: 'configuration', title: 'Workflow configuration' },
]

function requireElement(id: string): HTMLElement {
    const element = document.getElementById(id)
    if (!element) throw new Error(`Report template is missing #${id}.`)
    return element
}

function nodesFact(facts: HeaderFacts): { value: string; note?: string } {
    if (facts.nodeCount === null) return { value: 'Not recorded' }
    const label = countLabel(facts.nodeCount, 'unique node')
    if (facts.partialNodes)
        return {
            value: `At least ${label}`,
            note: 'Some membership was not recorded',
        }
    return { value: label, note: 'Recorded group membership' }
}

function SummaryFact({
    testId,
    label,
    value,
    note,
}: {
    testId: string
    label: string
    value: ReactNode
    note?: string
}) {
    return (
        <div nve-layout="column gap:xs" data-testid={testId}>
            <span nve-text="body sm medium muted">{label}</span>
            <strong nve-text="heading sm semibold">{value}</strong>
            {note && <span nve-text="body sm muted">{note}</span>}
        </div>
    )
}

function VerdictBadge({ verdict }: { verdict: Verdict }) {
    return createPortal(
        <nve-badge
            data-testid="report-verdict"
            status={verdict.status}
            prominence="emphasis"
        >
            {verdict.text}
        </nve-badge>,
        requireElement('report-title-badges')
    )
}

function CopyLinkButton() {
    function copy(event: MouseEvent): void {
        if (!(event.currentTarget instanceof HTMLElement))
            throw new Error('Copy report link has no button.')
        void window.maestro.copyToClipboard(window.location.href, {
            tooltipTrigger: event.currentTarget,
        })
    }
    return (
        <nve-button size="sm" container="flat" onClick={copy}>
            Copy report link
        </nve-button>
    )
}

type SummaryLoader = ReturnType<typeof useSummaries>

function PageActions({
    overview,
    summaryLoader,
    view,
    update,
}: {
    overview: V2Overview
    summaryLoader: SummaryLoader
    view: ReportView
    update: UpdateView
}) {
    return createPortal(
        <div nve-layout="row gap:sm align:vertical-center">
            <NeedAttention
                overview={overview}
                summaries={summaryLoader.states}
                request={summaryLoader.request}
                update={update}
                view={view}
            />
            <CopyLinkButton />
        </div>,
        requireElement('report-page-actions')
    )
}

// The tag reads its status once, so a new status remounts it. The tag has no
// NOT_STARTED, and PENDING is its not-yet-started status.
function WorkflowStatusTag({ status }: { status: string }) {
    return (
        <maestro-temporal-status-tag
            key={status}
            status={status === 'NOT_STARTED' ? 'PENDING' : status}
        ></maestro-temporal-status-tag>
    )
}

function StartTime({ startedAt }: { startedAt: string | null }) {
    if (!startedAt) return <>Not recorded</>
    return <time-renderer timestamp={startedAt}></time-renderer>
}

function Warnings({ warnings }: { warnings: string[] }) {
    return (
        <>
            {warnings.map((text, i) => {
                return (
                    <nve-alert
                        key={i}
                        status="warning"
                        data-testid="report-warning"
                    >
                        {text}
                    </nve-alert>
                )
            })}
        </>
    )
}

// Stored attention is labeled as stored, because it cannot tell a producer
// FAIL from an ERROR.
function attentionValue(facts: HeaderFacts): string {
    const parts = facts.effectiveAttention.map(([status, count]) => {
        return `${count} ${status}`
    })
    if (facts.storedAttention > 0) parts.push(`${facts.storedAttention} stored`)
    if (parts.length > 0) return parts.join(' · ')
    if (facts.loaded !== facts.summaryCount) return 'Not known'
    return facts.recordedAttention ? 'Recorded summary needs attention' : 'None'
}

function attentionNote(facts: HeaderFacts): string {
    const parts = [
        facts.loaded === facts.summaryCount
            ? `${countLabel(facts.summaryCount, 'summary')} loaded`
            : `${facts.loaded} of ${countLabel(facts.summaryCount, 'summary')} loaded`,
    ]
    if (facts.unavailable > 0) parts.push(`${facts.unavailable} unavailable`)
    if (facts.unmatched > 0) parts.push(`${facts.unmatched} unmatched`)
    if (facts.overriddenCount > 0)
        parts.push(countLabel(facts.overriddenCount, 'overridden result'))
    return parts.join(' · ')
}

function phaseNote(facts: HeaderFacts): string {
    const count = facts.phasesNeedingAttention
    const note = `${count} ${count === 1 ? 'needs' : 'need'} attention`
    return facts.partialPhases ? `${note} (partial)` : note
}

function AttentionFact({ facts }: { facts: HeaderFacts }) {
    if (facts.summaryCount === 0) return null
    const value = attentionValue(facts)
    const note = attentionNote(facts)
    return (
        <SummaryFact
            testId="report-summary-attention"
            label="Needs attention"
            value={value}
            note={note}
        />
    )
}

function ReportHeader({
    overview,
    summaryLoader,
    view,
    update,
}: {
    overview: V2Overview
    summaryLoader: SummaryLoader
    view: ReportView
    update: UpdateView
}) {
    const facts = headerFacts(overview, summaryLoader.states)
    const resultsText = facts.summaryCount
        ? `${facts.passed} / ${facts.total} passed`
        : 'No results recorded'
    const nodeFact = nodesFact(facts)
    const phaseNoteText = phaseNote(facts)
    return (
        <>
            <VerdictBadge verdict={facts.verdict} />
            <PageActions
                overview={overview}
                summaryLoader={summaryLoader}
                view={view}
                update={update}
            />
            <nve-card data-testid="report-summary-card">
                <nve-card-content>
                    <div nve-layout="column gap:lg">
                        <span nve-text="code">
                            {overview.workflow_id} · {overview.run_id}
                        </span>
                        <div nve-layout="row gap:xl align:wrap">
                            <SummaryFact
                                testId="report-workflow-status"
                                label="Workflow status"
                                value={
                                    <WorkflowStatusTag
                                        status={overview.status}
                                    />
                                }
                                note="Execution status · separate from report verdict"
                            />
                            <SummaryFact
                                testId="report-summary-results"
                                label="Report summary"
                                value={resultsText}
                                note="Stored effective counts"
                            />
                            <AttentionFact facts={facts} />
                            <SummaryFact
                                testId="report-summary-phases"
                                label="Phase results"
                                value={countLabel(
                                    overview.phases.length,
                                    'phase'
                                )}
                                note={phaseNoteText}
                            />
                            <SummaryFact
                                testId="report-summary-nodes"
                                label="Participating nodes"
                                value={nodeFact.value}
                                note={nodeFact.note}
                            />
                            <SummaryFact
                                testId="report-summary-start"
                                label="Recorded start"
                                value={
                                    <StartTime
                                        startedAt={overview.started_at}
                                    />
                                }
                                note={`Schema ${facts.schemas.join(', ') || 'not recorded'}`}
                            />
                        </div>
                        <Warnings warnings={overview.warnings} />
                    </div>
                </nve-card-content>
            </nve-card>
        </>
    )
}

function ReportSections({
    fileCount,
    contents,
}: {
    fileCount: number
    contents: Record<string, ReactNode>
}) {
    return (
        <>
            <nav
                aria-label="Report sections"
                nve-layout="row gap:sm align:wrap"
            >
                {SECTIONS.map(({ id, title }) => {
                    return (
                        <nve-button key={id} container="inline" size="sm">
                            <a href={`#${id}`}>
                                {title}
                                {id === 'artifacts' && ` ${fileCount}`}
                            </a>
                        </nve-button>
                    )
                })}
            </nav>
            {SECTIONS.map(({ id, title }) => {
                return (
                    <section
                        key={id}
                        id={id}
                        aria-labelledby={`${id}-heading`}
                        nve-layout="column gap:md"
                    >
                        {/* The configuration card's accordion header holds
                            its own configuration-heading. */}
                        {id !== 'configuration' && (
                            <h2
                                id={`${id}-heading`}
                                nve-text="heading"
                                tabIndex={-1}
                            >
                                {title}
                            </h2>
                        )}
                        {contents[id]}
                    </section>
                )
            })}
        </>
    )
}

type OverviewState =
    | { kind: 'loading' }
    | { kind: 'error'; message: string }
    | { kind: 'data'; overview: V2Overview; linkNotice: string | null }

function useOverview(boot: ReportBootstrap): {
    state: OverviewState
    retry: () => void
} {
    const [state, setState] = useState<OverviewState>({ kind: 'loading' })
    const [attempt, setAttempt] = useState(0)
    const { run, abort } = useAbortableFetch()
    useEffect(
        function fetchOverview() {
            run(
                function readExecutionOverview(signal) {
                    return readOverview(boot, signal)
                },
                {
                    onData: function onData(overview) {
                        const linkNotice = followLegacyLink(overview)
                        setState({ kind: 'data', overview, linkNotice })
                    },
                    onError: function onError(message) {
                        setState({ kind: 'error', message })
                    },
                }
            )
            return abort
        },
        [boot, attempt, run, abort]
    )
    function retry(): void {
        setState({ kind: 'loading' })
        setAttempt(function nextAttempt(count) {
            return count + 1
        })
    }
    return { state, retry }
}

// fragment_target scrolls to the URL's section once the page reports that its
// content is in the document.
function useAnnounceWhenLoaded(loaded: boolean): void {
    useEffect(
        function announceLoaded() {
            if (loaded) announceContentLoaded(document.documentElement)
        },
        [loaded]
    )
}

function LoadingNotice() {
    return (
        <p role="status" nve-text="body">
            Loading report…
        </p>
    )
}

function OverviewError({
    message,
    onRetry,
}: {
    message: string
    onRetry: () => void
}) {
    return (
        <nve-alert status="danger" data-testid="report-error">
            Could not load the execution overview. {message}
            <nve-button
                slot="actions"
                size="sm"
                container="flat"
                onClick={onRetry}
            >
                Retry
            </nve-button>
        </nve-alert>
    )
}

function focusResults(): void {
    requireElement('results-heading').focus()
}

// nve-alert's close button only dispatches close, so the page removes the
// alert itself and tells its owner.
function LinkNotice({
    message,
    testId,
    onClose,
}: {
    message: string
    testId: string
    onClose?: () => void
}) {
    const [closed, setClosed] = useState(false)
    if (closed) return null
    return (
        <nve-alert
            status="warning"
            closable
            data-testid={testId}
            onclose={function hideNotice() {
                setClosed(true)
                onClose?.()
            }}
        >
            {message}
        </nve-alert>
    )
}

function ReportContent({
    overview,
    linkNotice,
}: {
    overview: V2Overview
    linkNotice: string | null
}) {
    const summaryLoader = useSummaries(overview.sources)
    const { states, retry } = summaryLoader
    const { view, update } = useReportView(overview)
    // Source documents are listed with the run's artifacts.
    const fileCount = overview.sources.length + overview.artifacts.length
    const summaryNotices = overview.sources.map((summary) => {
        return (
            <SummaryNotice
                key={summary.summary_id}
                summary={summary}
                state={states.get(summary.summary_id)}
                onRetry={() => {
                    retry(summary.summary_id)
                }}
                restoreFocus={focusResults}
            />
        )
    })
    const resultsContent = (
        <>
            {summaryNotices}
            <ResultsWorkspace
                overview={overview}
                summaryLoader={summaryLoader}
                view={view}
                update={update}
            />
        </>
    )
    const artifactsContent = (
        <ReportArtifacts overview={overview} view={view} update={update} />
    )
    const configurationContent = (
        <ReportConfiguration overview={overview} view={view} update={update} />
    )
    return (
        <div nve-layout="column gap:lg">
            <ReportHeader
                overview={overview}
                summaryLoader={summaryLoader}
                view={view}
                update={update}
            />
            {linkNotice && (
                <LinkNotice
                    key={linkNotice}
                    message={linkNotice}
                    testId="report-link-notice"
                />
            )}
            {view.rejection && (
                <LinkNotice
                    key={view.rejection}
                    message={view.rejection}
                    testId="report-link-rejected"
                    onClose={function clearRejection() {
                        update({}, { replace: true, rejection: '' })
                    }}
                />
            )}
            <ReportSections
                fileCount={fileCount}
                contents={{
                    results: resultsContent,
                    artifacts: artifactsContent,
                    configuration: configurationContent,
                }}
            />
        </div>
    )
}

function ReportPage({ boot }: { boot: ReportBootstrap }) {
    const { state, retry } = useOverview(boot)
    useAnnounceWhenLoaded(state.kind === 'data')
    if (state.kind === 'loading') return <LoadingNotice />
    if (state.kind === 'error')
        return <OverviewError message={state.message} onRetry={retry} />
    return (
        <ReportContent
            overview={state.overview}
            linkNotice={state.linkNotice}
        />
    )
}

const bootstrap = requireElement('screen-test-report-bootstrap').textContent
if (!bootstrap) throw new Error('Report bootstrap is empty.')
createRoot(requireElement('screen-test-report-root')).render(
    <StrictMode>
        <ReportPage boot={JSON.parse(bootstrap) as ReportBootstrap} />
    </StrictMode>
)
