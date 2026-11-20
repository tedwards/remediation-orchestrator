// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import {
    afterEach,
    beforeEach,
    describe,
    expect,
    jest,
    test,
} from '@jest/globals'
import {
    headerFacts,
    loadedSummary,
    participants,
    phaseCards,
    phaseCardView,
    summaryFacts,
    phaseVerdict,
    reportVerdict,
    reportResultsView,
    resultRows,
    slurmNotation,
} from './screen_test_v2_adapter.js'
import {
    failureAction,
    readOverview,
    readSummary,
} from './screen_test_v2_api.js'
import { readReportView } from './screen_test_v2_state.js'
import type {
    RawTest,
    ResultsDocument,
    SummaryState,
    V2Analysis,
    V2Overview,
    V2Summary,
} from './screen_test_v2_types.js'

const document: ResultsDocument = {
    environment: { hosts: [] },
    result_summary: {},
    results: {
        tests: [
            {
                test_name: 'suite',
                status: 'FAIL',
                subtests: [
                    { test_name: 'repeat', status: 'PASS' },
                    { test_name: 'repeat', status: 'ERROR' },
                ],
            },
            { test_name: 'finish', status: 'SKIPPED' },
        ],
    },
}
const analysis: V2Analysis = {
    summary_id: 1,
    results: [
        { test_name: 'suite', stored_status: 'FAILED', overridden: false },
        { test_name: 'repeat', stored_status: 'PASSED', overridden: false },
        { test_name: 'repeat', stored_status: 'FAILED', overridden: false },
        { test_name: 'finish', stored_status: 'SKIPPED', overridden: false },
    ],
}
const summary: V2Summary = {
    summary_id: 1,
    phase_key: 'phase-1',
    test_type: 'SNST',
    schema_version: '2.1.0',
    overall_passed: false,
    total_tests: 4,
    passed_tests: 1,
    group_key: 'group',
    flagged_results: [{ position: 0 }, { position: 2 }],
}
const overview: V2Overview = {
    workflow_id: 'workflow',
    run_id: 'run',
    status: 'COMPLETED',
    started_at: null,
    completed_at: null,
    warnings: [],
    phases: [
        {
            key: 'phase-1',
            name: 'Phase 1',
            number: 1,
            groups: [{ hostnames: ['node-1', 'node-2', 'node-1'] }],
        },
    ],
    sources: [summary],
    artifacts: [],
}

describe('loadedSummary', () => {
    test.each([
        ['as recorded', false, 'FAILED', 'ERROR'],
        ['false positive', true, 'PASSED', 'PASS'],
        ['classification only', true, 'FAILED', 'ERROR'],
    ] as const)(
        '%s keeps nested duplicate tests in order',
        (_name, overridden, stored_status, expected) => {
            const data = structuredClone(analysis)
            Object.assign(data.results[2], { overridden, stored_status })
            const loaded = loadedSummary(document, data)
            expect(loaded.matched).toBe(true)
            expect(
                loaded.records.map((r) => {
                    return r.status
                })
            ).toEqual(['FAIL', 'PASS', expected, 'SKIPPED'])
        }
    )

    test.each(['name', 'missing', 'extra'])(
        'a %s mismatch cannot attach analysis',
        (mismatch) => {
            const data = structuredClone(analysis)
            if (mismatch === 'name') data.results[0].test_name = 'different'
            if (mismatch === 'missing') data.results.pop()
            if (mismatch === 'extra') data.results.push({ ...data.results[0] })
            const loaded = loadedSummary(document, data)
            expect(loaded.matched).toBe(false)
            expect(
                loaded.records.map((r) => {
                    return [r.status, r.analysis]
                })
            ).toEqual([
                ['FAIL', null],
                ['PASS', null],
                ['ERROR', null],
                ['SKIPPED', null],
            ])
        }
    )

    test('an empty summary loads without a failure', () => {
        const loaded = loadedSummary(
            {
                ...document,
                results: { tests: [] },
            },
            { ...analysis, results: [] }
        )
        expect(loaded).toMatchObject({ matched: true, records: [] })
    })

    test.each([undefined, null])(
        'a missing tests list fails to load (%s)',
        (tests) => {
            const malformed = {
                results: { tests },
            } as unknown as ResultsDocument
            expect(() => {
                loadedSummary(malformed, analysis)
            }).toThrow(TypeError)
            try {
                loadedSummary(malformed, analysis)
            } catch (error) {
                expect(failureAction(error)).toBe('retry')
            }
        }
    )
})

describe('headerFacts', () => {
    test('counts failed loads without hiding tests whose evidence is pending', () => {
        const sources = [1, 2, 3, 4, 5].map((summary_id) => {
            return { ...summary, summary_id }
        })
        const states: ReadonlyMap<number, SummaryState> = new Map<
            number,
            SummaryState
        >([
            [2, { kind: 'loading' }],
            [3, { kind: 'error', message: 'unavailable', action: 'retry' }],
            [4, loadedSummary(document, { ...analysis, results: [] })],
            [5, loadedSummary(document, analysis)],
        ])
        const facts = headerFacts({ ...overview, sources }, states)
        expect(facts).toMatchObject({
            passed: 5,
            total: 20,
            summaryCount: 5,
            nodeCount: 2,
            loaded: 1,
            unavailable: 2,
            storedAttention: 8,
            attentionByStatus: [
                ['FAIL', 1],
                ['ERROR', 1],
            ],
        })
    })

    test('orders all failure statuses and counts overrides without losing unknown statuses', () => {
        const statuses = [
            'FUTURE_STATUS',
            'ABORTED',
            'ERROR',
            'FAIL',
            'TIMEOUT',
            'PASS',
            'SKIPPED',
        ]
        const results = {
            ...document,
            results: {
                tests: statuses.map((status) => {
                    return { test_name: status, status }
                }),
            },
        }
        const data = {
            ...analysis,
            results: statuses.map((test_name) => {
                return {
                    test_name,
                    stored_status: 'FAILED',
                    overridden: test_name === 'ERROR',
                }
            }),
        }
        const facts = headerFacts(
            { ...overview, sources: [{ ...summary, total_tests: 7 }] },
            new Map([[1, loadedSummary(results, data)]])
        )
        expect(facts.attentionByStatus).toEqual([
            ['FAIL', 1],
            ['ERROR', 1],
            ['TIMEOUT', 1],
            ['ABORTED', 1],
            ['FUTURE_STATUS', 1],
        ])
        expect(facts.overriddenCount).toBe(1)
    })
})

describe('reportVerdict', () => {
    test.each([
        [0, 0, 0, false, false, 'unknown', 'NO RESULTS RECORDED'],
        [1, 0, 1, false, false, 'unknown', 'LOADING RESULTS'],
        [2, 0, 1, false, false, 'unknown', 'LOADING RESULTS'],
        [1, 0, 0, false, false, 'unknown', 'RESULTS NOT LOADED'],
        [1, 1, 0, false, false, 'success', 'ALL PASSED'],
        [1, 0, 1, true, false, 'danger', 'FAILED'],
        [1, 1, 0, true, false, 'danger', 'FAILED'],
        [2, 1, 1, false, true, 'danger', 'FAILED'],
    ] as const)(
        '%i summaries, %i loaded, %i loading, recorded failure %s, effective failure %s',
        (count, loaded, loading, recorded, effective, status, text) => {
            expect(
                reportVerdict(count, loaded, loading, recorded, effective)
            ).toEqual({ status, text })
        }
    )
})

describe('participants', () => {
    test('lists each host once', () => {
        expect(participants(overview.phases[0].groups, [summary])).toEqual({
            hosts: ['node-1', 'node-2'],
            partial: false,
        })
    })

    test.each([
        [
            'a group without hostnames',
            [{ hostnames: ['node-1'] }, { hostnames: [] }],
            [summary],
        ],
        [
            'a summary without a group',
            [{ hostnames: ['node-1'] }],
            [summary, { ...summary, summary_id: 2, group_key: null }],
        ],
    ])('%s makes the hosts a floor', (_name, groups, summaries) => {
        expect(participants(groups, summaries)).toEqual({
            hosts: ['node-1'],
            partial: true,
        })
    })

    test('no groups record no hosts', () => {
        expect(participants([], [])).toEqual({ hosts: [], partial: false })
    })
})

describe('phaseCards', () => {
    const phases = [
        { ...overview.phases[0], key: 'phase-a' },
        { ...overview.phases[0], key: 'phase-b', number: 2 },
    ]

    test('groups summaries by phase in phase order, unassigned last', () => {
        const sources = [
            { ...summary, summary_id: 1, phase_key: 'phase-b' },
            { ...summary, summary_id: 2, phase_key: null },
            { ...summary, summary_id: 3, phase_key: 'phase-a' },
            { ...summary, summary_id: 4, phase_key: 'phase-b' },
        ]
        expect(
            phaseCards({ ...overview, phases, sources }).map((card) => {
                return [
                    card.phase?.key ?? null,
                    card.summaries.map((source) => {
                        return source.summary_id
                    }),
                ]
            })
        ).toEqual([
            ['phase-a', [3]],
            ['phase-b', [1, 4]],
            [null, [2]],
        ])
    })

    test('a phase without summaries keeps its card', () => {
        expect(phaseCards({ ...overview, phases, sources: [] })).toEqual([
            { phase: phases[0], summaries: [] },
            { phase: phases[1], summaries: [] },
        ])
    })
})

describe('summaryFacts', () => {
    test('adds up stored counts and lists each test type once, in order', () => {
        const sources = [
            {
                ...summary,
                test_type: 'SNST',
                passed_tests: 13,
                total_tests: 14,
            },
            { ...summary, test_type: 'MNST', passed_tests: 1, total_tests: 1 },
            {
                ...summary,
                test_type: 'SNST',
                passed_tests: 14,
                total_tests: 14,
            },
        ]
        expect(summaryFacts(sources)).toEqual({
            passed: 28,
            total: 29,
            types: ['MNST', 'SNST'],
        })
    })

    test('no summaries have no counts or types', () => {
        expect(summaryFacts([])).toEqual({
            passed: 0,
            total: 0,
            types: [],
        })
    })
})

describe('phaseVerdict', () => {
    const passing = {
        ...summary,
        overall_passed: true,
        passed_tests: 4,
        flagged_results: [],
    }
    const passed = loadedSummary(
        {
            ...document,
            results: { tests: [{ test_name: 'a', status: 'PASS' }] },
        },
        {
            ...analysis,
            results: [
                { test_name: 'a', stored_status: 'PASSED', overridden: false },
            ],
        }
    )
    const overridden = loadedSummary(
        {
            ...document,
            results: { tests: [{ test_name: 'a', status: 'FAIL' }] },
        },
        {
            ...analysis,
            results: [
                { test_name: 'a', stored_status: 'PASSED', overridden: true },
            ],
        }
    )
    const unmatched = loadedSummary(document, { ...analysis, results: [] })

    test.each([
        ['not requested', passing, undefined, 'unknown', 'LOADING RESULTS'],
        ['loading', passing, { kind: 'loading' }, 'unknown', 'LOADING RESULTS'],
        [
            'unavailable',
            passing,
            { kind: 'error', message: 'unavailable', action: 'retry' },
            'unknown',
            'RESULTS NOT LOADED',
        ],
        ['unmatched', passing, unmatched, 'unknown', 'RESULTS NOT LOADED'],
        ['stored as failed', summary, undefined, 'danger', 'FAILED'],
        ['passed', passing, passed, 'success', 'PASSED'],
        ['passed by override', passing, overridden, 'success', 'PASSED'],
        [
            'failed by the producer',
            passing,
            loadedSummary(document, analysis),
            'danger',
            'FAILED',
        ],
    ] as const)(
        'a phase whose summary is %s',
        (_name, source, state, status, text) => {
            const states = new Map<number, SummaryState>()
            if (state) states.set(source.summary_id, state)
            expect(phaseVerdict([source], states)).toEqual({ status, text })
        }
    )

    test('every summary must load before a phase passes', () => {
        const second = { ...passing, summary_id: 2 }
        const states = new Map([[1, passed]])
        expect(phaseVerdict([passing, second], states).text).toBe(
            'LOADING RESULTS'
        )
        states.set(2, passed)
        expect(phaseVerdict([passing, second], states).text).toBe('PASSED')
    })

    test('a phase without summaries records no results', () => {
        expect(phaseVerdict([], new Map())).toEqual({
            status: 'unknown',
            text: 'NO RESULTS RECORDED',
        })
    })

    test('the header counts only recorded phases that failed', () => {
        const phases = [
            { ...overview.phases[0], key: 'phase-a' },
            { ...overview.phases[0], key: 'phase-b' },
            { ...overview.phases[0], key: 'phase-c' },
        ]
        const sources = [
            { ...summary, summary_id: 1, phase_key: 'phase-a' },
            { ...passing, summary_id: 2, phase_key: 'phase-b' },
            { ...summary, summary_id: 3, phase_key: null },
        ]
        const facts = headerFacts({ ...overview, phases, sources }, new Map())
        expect(facts.failedPhases).toBe(1)
    })
})

function usePluralize() {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
    beforeEach(() => {
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                maestro: {
                    pluralize: function pluralize(noun: string, count: number) {
                        return count === 1 ? noun : `${noun}s`
                    },
                },
            },
        })
    })
    afterEach(() => {
        if (previous) Object.defineProperty(globalThis, 'window', previous)
        else Reflect.deleteProperty(globalThis, 'window')
    })
}

describe('phaseCardView', () => {
    const phase = overview.phases[0]
    usePluralize()

    test('a recorded phase shows its participants and stored counts', () => {
        expect(
            phaseCardView({ phase, summaries: [summary] }, new Map())
        ).toEqual({
            id: 'phase-1',
            title: 'Phase 1',
            verdict: { status: 'danger', text: 'FAILED' },
            participants: '2 phase participants',
            members: 'node-[1-2]',
            failingNodes: '',
            tests: { passed: 1, total: 4, types: ['SNST'] },
        })
    })

    test('a phase without a name is titled by its number', () => {
        const unnamed = { ...phase, name: '', number: 2 }
        expect(
            phaseCardView({ phase: unnamed, summaries: [summary] }, new Map())
                .title
        ).toBe('Phase 2')
    })

    test.each([
        ['no recorded hosts', [{ hostnames: [] }], 'Participants not recorded'],
        [
            'a group without hostnames',
            [{ hostnames: ['node-1'] }, { hostnames: [] }],
            'At least 1 phase participant',
        ],
    ])('%s', (_name, groups, text) => {
        expect(
            phaseCardView(
                { phase: { ...phase, groups }, summaries: [summary] },
                new Map()
            ).participants
        ).toBe(text)
    })

    test('results without a phase share one anchor and record no participants', () => {
        const view = phaseCardView(
            { phase: null, summaries: [summary] },
            new Map()
        )
        expect(view).toMatchObject({
            id: 'unassigned-results',
            title: 'Results without a recorded phase',
            participants: null,
        })
    })

    test('a phase without summaries has no test counts', () => {
        expect(
            phaseCardView({ phase, summaries: [] }, new Map())
        ).toMatchObject({
            verdict: { status: 'unknown', text: 'NO RESULTS RECORDED' },
            tests: null,
        })
    })
})

describe('failureAction', () => {
    const fetchReport = jest.fn<typeof fetch>()
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
    beforeEach(() => {
        fetchReport.mockReset()
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: { maestro: { fetch: fetchReport } },
        })
    })
    afterEach(() => {
        if (previous) Object.defineProperty(globalThis, 'window', previous)
        else Reflect.deleteProperty(globalThis, 'window')
    })

    test.each([
        [403, null],
        [404, 'reload'],
        [422, null],
        [502, 'retry'],
    ] as const)('HTTP %i offers %s', async (status, action) => {
        fetchReport.mockResolvedValue(
            new Response('Request failed', { status })
        )
        await expect(
            readOverview(overview, new AbortController().signal).catch(
                failureAction
            )
        ).resolves.toBe(action)
    })

    test('network failures remain retryable', () => {
        expect(failureAction(new Error('network failure'))).toBe('retry')
    })
})

describe('readSummary', () => {
    const fetchReport = jest.fn<typeof fetch>()
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
    beforeEach(() => {
        fetchReport.mockReset()
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: { maestro: { fetch: fetchReport } },
        })
    })
    afterEach(() => {
        if (previous) Object.defineProperty(globalThis, 'window', previous)
        else Reflect.deleteProperty(globalThis, 'window')
    })

    test.each([
        ['the results document', '/json'],
        ['the stored analysis', '/report-data'],
    ])('waits for %s before it resolves', async (_name, heldPath) => {
        let release!: () => void
        const held = new Promise<void>((resolve) => {
            release = resolve
        })
        fetchReport.mockImplementation(async function read(input) {
            const path = input instanceof Request ? input.url : String(input)
            if (path.endsWith(heldPath)) await held
            return Response.json(path.endsWith('/json') ? document : analysis)
        })
        let settled = false
        const read = readSummary(summary, new AbortController().signal).then(
            function markSettled(value) {
                settled = true
                return value
            }
        )
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(fetchReport).toHaveBeenCalledTimes(2)
        expect(settled).toBe(false)
        release()
        await expect(read).resolves.toEqual({ results: document, analysis })
    })
})

function resultFixture(tests: RawTest[]) {
    const execution = { ...overview, sources: [{ ...summary }] }
    const state = loadedSummary(
        {
            environment: {
                hosts: [
                    { hostname: 'node-01.example' },
                    { hostname: 'node-02.example' },
                ],
            },
            result_summary: {},
            results: { tests },
        },
        { summary_id: 1, results: [] }
    )
    const states = new Map<number, SummaryState>([[1, state]])
    const view = readReportView(
        new URL('https://maestro.test/report'),
        execution
    )
    function render(changes: Partial<typeof view> = {}) {
        return reportResultsView(execution, states, { ...view, ...changes })
    }
    return { execution, state, states, render }
}

describe('result display values', () => {
    usePluralize()
    test.each([
        [[], ''],
        [
            ['node-03', 'node-01', 'node-02', 'node-02', 'node-05'],
            'node-[01-03,05]',
        ],
        [
            [
                'node-9007199254740993',
                'node-9007199254740992',
                'node-9007199254740995',
            ],
            'node-[9007199254740992-9007199254740993,9007199254740995]',
        ],
        [
            ['192.0.2.1', '::1', 'left.example → right.example'],
            '192.0.2.1, ::1, left.example → right.example',
        ],
    ] as const)(
        'formats recorded membership %j without inventing nodes',
        (hosts, expected) => {
            expect(slurmNotation(hosts)).toBe(expected)
        }
    )

    test.each([
        [
            'shared',
            [false, false],
            '2 phase participants · shared result',
            null,
            '1 failing group',
        ],
        [
            'per-host',
            [true, true],
            '1 node with recorded host results',
            '1 failing node',
            null,
        ],
        [
            'hybrid',
            [true, false],
            '2 nodes · shared and per-host results',
            '1 failing node',
            '1 failing group',
        ],
    ] as const)(
        '%s scope preserves host evidence and deduplicates repeated groups',
        (_name, perHost, label, nodes, groups) => {
            const fixture = resultFixture(
                perHost.map((hasHost) => {
                    return {
                        test_name: 'network',
                        status: 'FAIL',
                        per_host_results: hasHost
                            ? [{ hostname: 'node-01.example', status: 'FAIL' }]
                            : [],
                    }
                })
            )
            const row = fixture.render().phases[0].table.rows[0]
            expect(row.scope.label).toBe(label)
            expect(row.failing).toMatchObject({
                nodeCount: nodes,
                groupCount: groups,
            })
            if (groups)
                expect(row.failing.groups).toEqual([
                    {
                        summaryID: 1,
                        membership: 'node-[01-02]',
                        summary: ' · summary #1',
                    },
                ])
            expect(row.detail).toBe('2 summary results')
        }
    )

    test('counts PASS only, retains unexpected outcomes and selects the first visible failure', () => {
        const fixture = resultFixture(
            ['PASS', 'SKIPPED', 'UNRECOGNIZED'].map((status) => {
                return { test_name: 'network', status }
            })
        )
        const selected = fixture.render({ source: 1, path: '/results/tests/0' })
        const row = selected.phases[0].table.rows[0]
        expect(selected.phases[0].table.selectedRowKey).toBe(row.key)
        expect(row.passed).toBe('1 / 3 passed')
        expect(row.outcomes).toEqual([
            { text: 'UNRECOGNIZED', tone: 'unknown' },
        ])
        expect(row.record.path).toBe('/results/tests/2')
        expect(
            fixture.render({ status: 'SKIPPED' }).phases[0].table.rows[0].record
                .path
        ).toBe('/results/tests/1')
    })

    test('filters count matching records while rows retain all their results and shared selections can be excluded', () => {
        const fixture = resultFixture([
            { test_name: 'network', status: 'PASS' },
            { test_name: 'network', status: 'FAIL' },
        ])
        const filtered = fixture.render({
            source: 1,
            path: '/results/tests/1',
            status: 'PASS',
            node: 'node-01',
        })
        expect(filtered.toolbar.showing).toBe('Showing 1 of 2 results')
        expect(filtered.phases[0].table.rows[0].passed).toBe('1 / 2 passed')
        expect(filtered.selectionExcluded).toBe(true)
        expect(fixture.render({ status: 'PASS' }).selectionExcluded).toBe(false)
        const missing = fixture.render({
            test: 'missing',
            node: 'retained',
            status: 'UNKNOWN',
        })
        expect(missing.phases[0].table).toMatchObject({
            rows: [],
            emptyMessage: 'No results match these filters.',
        })
        expect(missing.toolbar.showing).toBe('Showing 0 of 2 results')
        expect(missing.toolbar.filters).toEqual({
            test: { value: 'missing', options: ['missing', 'network'] },
            node: {
                value: 'retained',
                options: ['node-01', 'node-02', 'retained'],
            },
            status: { value: 'UNKNOWN', options: ['FAIL', 'PASS', 'UNKNOWN'] },
        })
        expect(fixture.render().toolbar.showing).toBeNull()
    })

    test('producer bad_nodes is retained as recorded; derived run hosts exclude context and unfinished outcomes', () => {
        const fixture = resultFixture([
            {
                test_name: 'network',
                status: 'FAIL',
                per_host_results: [
                    { hostname: 'node-01.example', status: 'UNRECOGNIZED' },
                    { hostname: 'left → right', status: 'FAIL' },
                ],
            },
        ])
        fixture.state.results.result_summary.bad_nodes = [
            'producer-only',
            'left → right',
        ]
        fixture.state.results.results.host_results = [
            { hostname: 'node-02.example', status: 'RUNNING' },
            { hostname: 'not-a-node', status: 'FAIL' },
        ]
        const phase = fixture.render().phases[0]
        expect(phase.card.failingNodes).toBe(
            'left → right, node-01, producer-only'
        )
        expect(phase.table.rows[0].failing.nodes).toBe('node-01')
        expect(phase.table.rows[0].detail).toBe(
            '1 summary result · 1 pair / labeled contexts'
        )
        fixture.state.results.results.host_results[0].status = 'ERROR'
        expect(fixture.render().phases[0].card.failingNodes).toBe(
            'left → right, node-[01-02], producer-only'
        )
        fixture.state.results.result_summary.bad_nodes = []
        fixture.state.results.results.host_results = []
        fixture.state.records[0].status = 'PASS'
        const overridden = fixture.render().phases[0]
        expect(overridden.card.failingNodes).toBe('')
        expect(overridden.table.rows[0].failing).toMatchObject({
            nodeCount: null,
            groupCount: null,
        })
    })

    test.each(['loading', 'error'] as const)(
        'a %s summary stays explicit beside loaded row counts',
        (kind) => {
            const fixture = resultFixture([
                { test_name: 'network', status: 'PASS' },
            ])
            fixture.execution.sources.push({ ...summary, summary_id: 2 })
            fixture.states.set(
                2,
                kind === 'loading'
                    ? { kind }
                    : { kind, message: 'Unavailable', action: 'retry' }
            )
            const row = fixture.render().phases[0].table.rows[0]
            expect([row.pending, row.unavailable]).toEqual(
                kind === 'loading'
                    ? ['1 summary loading', null]
                    : [null, '1 summary unavailable']
            )
        }
    )

    test('full ancestry separates repeated parents and merges the same test across reordered summaries', () => {
        const suite = {
            test_name: 'suite',
            status: 'PASS',
            subtests: [{ test_name: 'check', status: 'FAIL' }],
        }
        const fixture = resultFixture(
            ['alpha', 'beta'].map((test_name) => {
                return { test_name, status: 'PASS', subtests: [suite] }
            })
        )
        const checks = fixture.render().phases[0].table.rows.filter((row) => {
            return row.name === 'check'
        })
        expect(
            checks.map((row) => {
                return row.detail
            })
        ).toEqual([
            '1 summary result · Subtest of alpha / suite',
            '1 summary result · Subtest of beta / suite',
        ])
        const reordered = structuredClone(fixture.state.results)
        reordered.results.tests.reverse()
        fixture.execution.sources.push({ ...summary, summary_id: 2 })
        fixture.states.set(
            2,
            loadedSummary(reordered, { summary_id: 2, results: [] })
        )
        const sameChains = resultRows(fixture.execution, fixture.states).filter(
            (row) => {
                return row.name === 'check'
            }
        )
        expect(sameChains).toHaveLength(2)
        for (const row of sameChains)
            expect(
                row.records.map((record) => {
                    return record.summaryID
                })
            ).toEqual([1, 2])
    })

    test('unassigned results keep their own phase and missing membership stays explicit', () => {
        const fixture = resultFixture([{ test_name: 'check', status: 'PASS' }])
        fixture.execution.sources[0].phase_key = null
        const phases = fixture.render().phases
        expect(phases[0].table.hasResults).toBe(false)
        expect(phases[1].card.id).toBe('unassigned-results')
        expect(phases[1].table.rows).toHaveLength(1)
        fixture.state.environment = new Set()
        expect(fixture.render().phases[1].table.rows[0].scope).toEqual({
            members: '',
            label: 'Not recorded',
        })
    })
})
