// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import type {
    ResultsDocument,
    ReportBootstrap,
    V2Overview,
    V2Analysis,
    V2Summary,
} from './screen_test_v2_types'

// Stored outcomes must describe the same metric population as the document.
export class ReportMetricPopulationError extends Error {
    constructor() {
        super('Report data could not be read.')
        this.name = 'ReportMetricPopulationError'
    }
}

class ReportRequestError extends Error {
    status: number
    constructor(message: string, status: number) {
        super(message)
        this.name = 'ReportRequestError'
        this.status = status
    }
}

class ReportStaleError extends Error {
    constructor() {
        super('Its results were recorded again after this report loaded.')
        this.name = 'ReportStaleError'
    }
}

// Stale or missing summary evidence requires refreshing the overview.
// Other client errors need the request or access problem fixed.
export function failureAction(error: unknown): 'retry' | 'reload' | null {
    if (error instanceof ReportStaleError) return 'reload'
    if (error instanceof ReportMetricPopulationError) return null
    if (!(error instanceof ReportRequestError) || error.status >= 500)
        return 'retry'
    return error.status === 404 ? 'reload' : null
}

// window.maestro.fetch carries the tenant header that a raw fetch drops. A
// failed read throws the server's plain-text message.
async function readReportJSON<T>(
    path: string,
    signal: AbortSignal
): Promise<T> {
    const response = await window.maestro.fetch(path, { signal })
    if (response.ok) {
        const body: T = await response.json()
        return body
    }
    throw requestError(response, await response.text())
}

function requestError(response: Response, body: string): ReportRequestError {
    const plainText =
        response.headers.get('Content-Type')?.startsWith('text/plain') ?? false
    const message = plainText ? body.trim() : ''
    return new ReportRequestError(
        message || `Report request failed (${response.status}).`,
        response.status
    )
}

export const PREVIEW_LIMIT = 1024 * 1024

// size is the response's Content-Length, or null when that header is absent,
// is not a byte count, or counts encoded bytes.
export type Preview = { text: string; truncated: boolean; size: number | null }

// Streams a same-origin file and cancels the read at PREVIEW_LIMIT bytes, so a
// large file never loads whole. The text is shown as recorded, so no number
// or key order changes.
export async function readPreview(
    path: string,
    signal: AbortSignal
): Promise<Preview> {
    const response = await window.maestro.fetch(path, { signal })
    if (!response.ok) throw requestError(response, await response.text())
    const encoding = response.headers.get('Content-Encoding')
    const header =
        encoding === null || encoding === 'identity'
            ? response.headers.get('Content-Length')
            : null
    const declared =
        header !== null && /^\d+$/.test(header) ? Number(header) : NaN
    const size = Number.isSafeInteger(declared) ? declared : null
    const reader = response.body?.getReader()
    if (!reader) throw new Error('The file response has no body.')
    // A streaming decoder holds back a character the limit cuts in two.
    const decoder = new TextDecoder()
    let text = ''
    let received = 0
    for (;;) {
        // eslint-disable-next-line no-await-in-loop -- Read streaming chunks in order.
        const { done, value } = await reader.read()
        if (done) break
        const room = PREVIEW_LIMIT - received
        received += value.length
        if (value.length > room) {
            // eslint-disable-next-line no-await-in-loop -- Cancel before returning the bounded preview.
            await reader.cancel()
            text += decoder.decode(value.subarray(0, room), { stream: true })
            return { text, truncated: true, size }
        }
        text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return { text, truncated: false, size }
}

export function readOverview(
    boot: ReportBootstrap,
    signal: AbortSignal
): Promise<V2Overview> {
    return readReportJSON(
        `/api/v1/screen-test/runs/${encodeURIComponent(boot.workflow_id)}/report-overview?run_id=${encodeURIComponent(boot.run_id)}`,
        signal
    )
}

export function resultsURL(summaryID: number): string {
    return `/screen-test/results/${summaryID}/json`
}

function analysisURL(summaryID: number): string {
    return `/api/v1/screen-test/summaries/${summaryID}/report-data`
}

// A summary's analysis must still match the overview it was listed in.
export async function readAnalysis(
    summary: V2Summary,
    signal: AbortSignal
): Promise<V2Analysis> {
    const analysis = await readReportJSON<V2Analysis>(
        analysisURL(summary.summary_id),
        signal
    )
    if (analysis.updated_at !== summary.updated_at) throw new ReportStaleError()
    return analysis
}

// A summary attaches only when both reads succeed, so partial analysis never
// attaches.
export async function readSummary(
    summary: V2Summary,
    signal: AbortSignal
): Promise<{ results: ResultsDocument; analysis: V2Analysis }> {
    const [results, analysis] = await Promise.all([
        readReportJSON<ResultsDocument>(resultsURL(summary.summary_id), signal),
        readAnalysis(summary, signal),
    ])
    return { results, analysis }
}
