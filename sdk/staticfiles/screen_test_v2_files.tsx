// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { useAbortableFetch } from './components/useAbortableFetch'
import {
    countLabel,
    participants,
    slurmNotation,
} from './screen_test_v2_adapter'
import {
    resultsURL,
    failureAction,
    PREVIEW_LIMIT,
    readPreview,
} from './screen_test_v2_api'
import type { Preview } from './screen_test_v2_api'
import { useNearViewport } from './screen_test_v2_summaries'
import { useAccordionField } from './screen_test_v2_state'
import type { ReportView, UpdateView } from './screen_test_v2_state'
import type { V2Configuration, V2Overview } from './screen_test_v2_types'

// Tree nodes do not wrap by default, so a long filename would widen the tree
// past its column and under the viewer.
const WRAP_NODE = { '--text-wrap': 'wrap' }

type ReportFile = {
    key: string
    id: number
    summary_id: number
    name: string
    source: boolean
    downloadable: boolean
}

type PreviewState =
    | { kind: 'loading' }
    | {
          kind: 'error'
          message: string
          action: 'retry' | 'reload' | null
      }
    | { kind: 'data'; preview: Preview }

function previewURL(file: ReportFile): string | null {
    if (!file.downloadable) return null
    if (file.source) return resultsURL(file.id)
    return `/screen-test/run-artifacts/${file.id}/view`
}

function downloadURL(file: ReportFile): string {
    if (file.source) return resultsURL(file.id)
    return `/screen-test/run-artifacts/${file.id}/download`
}

// Retry unmounts its own button, so focus returns to the viewer's heading
// after a retried read settles.
function useFilePreview(
    url: string | null,
    active: boolean,
    heading: RefObject<HTMLHeadingElement | null>
): { state: PreviewState; retry: () => void } {
    const [state, setState] = useState<PreviewState>({ kind: 'loading' })
    const [attempt, setAttempt] = useState(0)
    const { run, abort } = useAbortableFetch()
    // onError receives only the message, so the fetcher records the recovery
    // action here first.
    const recovery = useRef<'retry' | 'reload' | null>(null)
    const retrying = useRef(false)
    useEffect(
        function readFilePreview() {
            if (url === null || !active) return abort
            run(
                function readBoundedPreview(signal) {
                    return readPreview(url, signal).catch(
                        function recordRecovery(error: unknown) {
                            recovery.current = failureAction(error)
                            throw error
                        }
                    )
                },
                {
                    onData: function onData(preview) {
                        setState({ kind: 'data', preview })
                    },
                    onError: function onError(message) {
                        setState({
                            kind: 'error',
                            message,
                            action: recovery.current,
                        })
                    },
                }
            )
            return abort
        },
        [url, active, attempt, run, abort]
    )
    useEffect(
        function focusAfterRetry() {
            if (!retrying.current) return
            retrying.current = false
            if (document.activeElement === document.body)
                heading.current?.focus()
        },
        [state, heading]
    )
    function retry(): void {
        retrying.current = true
        setState({ kind: 'loading' })
        setAttempt(function nextAttempt(count) {
            return count + 1
        })
    }
    return { state, retry }
}

function PreviewBody({
    file,
    url,
    state,
    onRetry,
}: {
    file: ReportFile
    url: string | null
    state: PreviewState
    onRetry: () => void
}) {
    if (url === null)
        return <p nve-text="body">The recorded file is unavailable.</p>
    if (state.kind === 'loading')
        return (
            <p role="status" nve-text="body">
                Loading preview…
            </p>
        )
    if (state.kind === 'error')
        return (
            <nve-alert status="danger" data-testid="report-artifact-error">
                Could not preview {file.name}. {state.message}
                <RecoveryButton action={state.action} onRetry={onRetry} />
            </nve-alert>
        )
    const { preview } = state
    return (
        <>
            {preview.truncated && (
                <nve-alert status="warning">
                    Preview shows the first{' '}
                    <nve-format-bytes display="binary" value={PREVIEW_LIMIT} />{' '}
                    as recorded. Download the file for the rest.
                </nve-alert>
            )}
            <nve-codeblock
                data-testid="report-artifact-preview"
                code={preview.text}
                style={{ height: 'min(60vh, 36rem)' }}
            />
        </>
    )
}

function RecoveryButton({
    action,
    onRetry,
}: {
    action: 'retry' | 'reload' | null
    onRetry: () => void
}) {
    if (!action) return null
    const label = action === 'retry' ? 'Retry' : 'Reload report'
    function recover(): void {
        if (action === 'reload') {
            window.location.reload()
            return
        }
        onRetry()
    }
    return (
        <nve-button slot="actions" size="sm" container="flat" onClick={recover}>
            {label}
        </nve-button>
    )
}

function PreviewSize({ state }: { state: PreviewState }) {
    if (state.kind !== 'data') return null
    if (state.preview.size === null) return <>{' · '}Not recorded</>
    return (
        <>
            {' · '}
            <nve-format-bytes data-testid="report-artifact-size">
                {state.preview.size}
            </nve-format-bytes>
        </>
    )
}

function DownloadLink({ file }: { file: ReportFile }) {
    if (!file.downloadable)
        return <span nve-text="body sm muted">Download unavailable.</span>
    return (
        <nve-button size="sm" container="flat">
            <a href={downloadURL(file)} download={file.name}>
                <nve-icon name="download" size="sm" aria-hidden="true" />{' '}
                Download
            </a>
        </nve-button>
    )
}

// One bounded reader serves source documents and other artifacts, so every
// preview comes from the recorded file, never from a loaded document.
function FileViewer({ file, active }: { file: ReportFile; active: boolean }) {
    const heading = useRef<HTMLHeadingElement>(null)
    const url = previewURL(file)
    const { state, retry } = useFilePreview(url, active, heading)
    const label = file.source ? 'Original producer JSON' : 'Run artifact'
    return (
        <section
            aria-labelledby="artifact-viewer-name"
            data-testid="report-artifact-viewer"
            nve-layout="column gap:sm"
        >
            <div nve-layout="row gap:sm align:space-between align:vertical-center">
                <div nve-layout="column gap:xs">
                    <h3
                        ref={heading}
                        id="artifact-viewer-name"
                        nve-text="heading sm"
                        tabIndex={-1}
                    >
                        {file.name}
                    </h3>
                    <span nve-text="body sm muted">
                        {label} · summary {`#${file.summary_id}`}
                        {url === null && ' · Not recorded'}
                        <PreviewSize state={state} />
                    </span>
                </div>
                <DownloadLink file={file} />
            </div>
            <nve-divider />
            <PreviewBody file={file} url={url} state={state} onRetry={retry} />
        </section>
    )
}

export function reportFiles(overview: V2Overview): ReportFile[] {
    const summaries = overview.sources.map((summary) => {
        return {
            key: `s${summary.summary_id}`,
            id: summary.summary_id,
            summary_id: summary.summary_id,
            name: summary.name,
            source: true,
            downloadable: true,
        }
    })
    const artifacts = overview.artifacts.map((artifact) => {
        return {
            ...artifact,
            key: `a${artifact.artifact_id}`,
            id: artifact.artifact_id,
            source: false,
        }
    })
    return [...summaries, ...artifacts]
}

// A tree node reports both click and keyboard selection as one event.
function useTreeSelection(update: UpdateView) {
    const [tree, setTree] = useState<HTMLElement | null>(null)
    useEffect(
        function listenForSelection() {
            if (!tree) return undefined
            function chosen(event: Event): void {
                if (!(event.target instanceof HTMLElement)) return
                const key = event.target.dataset.file
                if (key) update({ artifact: key })
            }
            tree.addEventListener('select', chosen)
            return function stopListening() {
                tree.removeEventListener('select', chosen)
            }
        },
        [tree, update]
    )
    return setTree
}

function FileGroup({
    title,
    items,
    selected,
}: {
    title: string
    items: ReportFile[]
    selected: ReportFile | undefined
}) {
    if (!items.length) return null
    return (
        <nve-tree-node expanded data-testid="report-artifact-group">
            {title}
            {items.map((item) => {
                return (
                    <nve-tree-node
                        key={item.key}
                        data-file={item.key}
                        data-testid="report-artifact-file"
                        selected={item === selected}
                        style={WRAP_NODE}
                    >
                        <span style={{ overflowWrap: 'anywhere' }}>
                            {item.name}
                        </span>{' '}
                        <span nve-text="body sm muted">
                            summary {`#${item.summary_id}`}
                        </span>
                    </nve-tree-node>
                )
            })}
        </nve-tree-node>
    )
}

function selectedFile(
    files: ReportFile[],
    artifact: string
): ReportFile | undefined {
    if (!artifact) return files[0]
    return files.find((item) => {
        return item.key === artifact
    })
}

export function ReportArtifacts({
    overview,
    view,
    update,
}: {
    overview: V2Overview
    view: ReportView
    update: UpdateView
}) {
    const { ref, near } = useNearViewport()
    const setTree = useTreeSelection(update)
    const files = reportFiles(overview)
    const file = selectedFile(files, view.artifact)
    let viewer: ReactNode = (
        <nve-alert status="warning">
            The shared artifact is no longer part of this execution.
        </nve-alert>
    )
    if (file) viewer = <FileViewer key={file.key} file={file} active={near} />
    let content: ReactNode = (
        <div nve-layout="grid gap:lg">
            <div nve-layout="span:12 @lg|span:3">
                <nve-tree
                    ref={setTree}
                    aria-label="Artifact files"
                    behavior-expand
                    selectable="single"
                >
                    <FileGroup
                        title="Run source files"
                        items={files.filter((item) => {
                            return item.source
                        })}
                        selected={file}
                    />
                    <FileGroup
                        title="Other artifacts"
                        items={files.filter((item) => {
                            return !item.source
                        })}
                        selected={file}
                    />
                </nve-tree>
            </div>
            <div nve-layout="span:12 @lg|span:9">{viewer}</div>
        </div>
    )
    if (files.length === 0 && !view.artifact)
        content = <p nve-text="body">No files recorded.</p>
    return (
        <nve-card ref={ref} data-testid="report-artifacts-card">
            <nve-card-content>
                {files.length > 0 && (
                    <p nve-text="body sm muted">
                        {countLabel(files.length, 'recorded file')}
                    </p>
                )}
                {content}
            </nve-card-content>
        </nve-card>
    )
}

function selectionText(selection: V2Configuration['node_selection']): string {
    if (!selection) return 'Not recorded'
    if (selection.slurm_reservation) return selection.slurm_reservation
    if (selection.explicit_nodes?.length)
        return countLabel(selection.explicit_nodes.length, 'explicit node')
    return 'See recorded settings'
}

function participantsText(members: ReturnType<typeof participants>): string {
    if (!members.hosts.length) return 'Recorded participants: Not recorded'
    const partial = members.partial
        ? ' (partial: some summaries or groups recorded no membership)'
        : ''
    return `Recorded participants: ${slurmNotation(members.hosts)}${partial}`
}

function TagList({ tags }: { tags: string[] | null }) {
    if (!tags?.length) return <>None recorded</>
    return (
        <>
            {tags.map((tag, i) => {
                return (
                    <nve-tag key={`${i} ${tag}`} readonly color="gray-slate">
                        {tag}
                    </nve-tag>
                )
            })}
        </>
    )
}

export function ReportConfiguration({
    overview,
    view,
    update,
}: {
    overview: V2Overview
    view: ReportView
    update: UpdateView
}) {
    const config = overview.configuration
    const card = useAccordionField(view, update, 'configuration')
    const settings = useAccordionField(view, update, 'settings')
    const members = participants(
        overview.phases.flatMap((phase) => {
            return phase.groups
        }),
        overview.sources
    )
    const recordedNote = 'From recorded workflow configuration'
    const fields: [string, string, ReactNode, string?][] = [
        ['script', 'Script', config.script_name, recordedNote],
        ['entrypoint', 'Entrypoint', config.entrypoint_name, recordedNote],
        ['run', 'Orchestration run ID', overview.run_id, recordedNote],
        ['parallel', 'Maximum parallel tests', config.max_parallel_tests],
        [
            'selection',
            'Node selection / reservation',
            selectionText(config.node_selection),
            participantsText(members),
        ],
        ['tags', 'Workflow tags', <TagList key="tags" tags={config.tags} />],
    ]
    return (
        <nve-card data-testid="report-configuration-card">
            <nve-accordion
                ref={card.ref}
                data-testid="report-configuration-accordion"
                behavior-expand
                container="flat"
                expanded={card.expanded}
            >
                <nve-accordion-header>
                    <h2
                        id="configuration-heading"
                        slot="prefix"
                        nve-text="heading"
                        nve-layout="row gap:sm align:vertical-center"
                    >
                        <nve-icon name="gear" size="sm" aria-hidden="true" />{' '}
                        Workflow configuration
                    </h2>
                </nve-accordion-header>
                <nve-accordion-content>
                    <div nve-layout="column gap:lg">
                        <div nve-layout="grid gap:lg span-items:12 @md|span-items:6 @xl|span-items:4">
                            {fields.map(([id, label, value, note]) => {
                                return (
                                    <div
                                        key={id}
                                        data-testid={`report-config-${id}`}
                                        nve-layout="column gap:xs"
                                    >
                                        <span nve-text="body sm medium muted">
                                            {label}
                                        </span>
                                        <span
                                            nve-text="code"
                                            nve-layout="row gap:xs align:wrap"
                                        >
                                            {value}
                                        </span>
                                        {note && (
                                            <span nve-text="body sm muted">
                                                {note}
                                            </span>
                                        )}
                                    </div>
                                )
                            })}
                        </div>
                        <nve-accordion
                            ref={settings.ref}
                            data-testid="report-config-settings"
                            behavior-expand
                            container="flat"
                            expanded={settings.expanded}
                        >
                            <nve-accordion-header>
                                <span>Recorded workflow settings (JSON)</span>
                            </nve-accordion-header>
                            <nve-accordion-content>
                                <nve-codeblock
                                    data-testid="report-config-json"
                                    language="json"
                                    code={JSON.stringify(config, null, 2)}
                                />
                            </nve-accordion-content>
                        </nve-accordion>
                    </div>
                </nve-accordion-content>
            </nve-accordion>
        </nve-card>
    )
}
