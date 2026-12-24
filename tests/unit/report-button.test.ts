// "Report a problem" in the popup and on its page in a tab (report-button.ts):
// what it asks Firefox, and where. Answering Firefox's question can close the
// popup, and what was to happen next goes with it, so the popup must never ask.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { askThenReport, reportProblem } from '../../src/src/report-button'

// What the background was told, the tabs opened, and the popups open. Chrome's
// and Firefox's APIs are separate objects, as in the browsers, so a test sees
// which one was asked.
const told: unknown[] = []
const tabs: string[] = []
const popup = { close: vi.fn() }
let popups: Array<typeof popup> = []
const shared = {
    runtime: {
        getURL: (page: string) => `moz-extension://twisitter/${page}`,
        sendMessage: async (m: unknown) => (told.push(m), { ok: true }),
    },
    tabs: { create: async ({ url }: { url: string }) => void tabs.push(url) },
    extension: { getViews: ({ type }: { type: string }) => (type === 'popup' ? popups : []) },
}
const chromeAsks = vi.fn()
const firefoxAsks = vi.fn()
const firefoxLooks = vi.fn()
;(globalThis as any).chrome = { ...shared, permissions: { request: chromeAsks, contains: chromeAsks } }
;(globalThis as any).browser = { ...shared, permissions: { request: firefoxAsks, contains: firefoxLooks } }

const DATA = { data_collection: ['technicalAndInteraction'] }
const form = (details: boolean) => ({ action: 'open-report', details })
// what a Firefox from before the setting (115 to 139) says to either
const tooOld = (call: string) => () => {
    throw new Error(`Type error for parameter permissions (Unexpected property "data_collection") for permissions.${call}.`)
}

beforeEach(() => {
    told.length = tabs.length = 0
    popups = []
    for (const f of [popup.close, chromeAsks, firefoxAsks, firefoxLooks]) f.mockReset()
})
afterEach(() => {
    expect(chromeAsks).not.toHaveBeenCalled()
    vi.unstubAllGlobals() // back to the Chrome build vitest.config.ts defines
})

describe('on Chrome and Edge', () => {
    it('opens the form with the details, and asks nothing', async () => {
        await reportProblem()
        popups = [popup]
        await reportProblem()
        await askThenReport()
        expect(told).toEqual([form(true), form(true), form(true)])
        expect(tabs).toEqual([])
    })
})

describe('on Firefox', () => {
    beforeEach(() => {
        vi.stubGlobal('__BUILT_FOR__', 'firefox')
    })

    describe.each([
        ['the popup’s page in a tab', reportProblem],
        ['the page the popup opens', askThenReport],
    ])('%s', (_where, report) => {
        it('asks first, before anything waits, and says to send the details with a yes', async () => {
            firefoxAsks.mockResolvedValue(true)
            const done = report()
            // still in the click, which Firefox must count as the person's own action to ask
            expect(firefoxAsks).toHaveBeenCalledWith(DATA)
            await done
            expect(told).toEqual([form(true)])
        })

        it('opens the form without them after a no, or when asking fails', async () => {
            firefoxAsks.mockResolvedValue(false)
            await report()
            firefoxAsks.mockRejectedValue(new Error('permissions.request may only be called from a user input handler'))
            await report()
            expect(told).toEqual([form(false), form(false)])
        })

        it('sends them on a Firefox from before the setting, which has nothing to ask', async () => {
            firefoxAsks.mockImplementation(tooOld('request'))
            await report()
            expect(told).toEqual([form(true)])
        })

        it('asks once, however often it’s clicked while the question is open', async () => {
            let answer = (_yes: boolean) => {}
            firefoxAsks.mockReturnValue(new Promise(r => (answer = r)))
            const clicks = [report(), report()]
            answer(true)
            await Promise.all(clicks)
            expect(firefoxAsks).toHaveBeenCalledTimes(1)
            expect(told).toEqual([form(true)])
        })
    })

    describe('the popup never asks', () => {
        const PAGE = 'moz-extension://twisitter/src/popup.html#report'
        beforeEach(() => {
            popups = [popup]
        })
        afterEach(() => {
            expect(firefoxAsks).not.toHaveBeenCalled()
            expect(popup.close).toHaveBeenCalled() // or it would cover what opened
        })

        it('and opens the form with the details when Firefox has a yes already', async () => {
            firefoxLooks.mockResolvedValue(true)
            await reportProblem()
            expect(firefoxLooks).toHaveBeenCalledWith(DATA)
            expect(told).toEqual([form(true)])
            expect(tabs).toEqual([])
        })

        it('but opens the page that asks when it hasn’t, and one after a double click', async () => {
            firefoxLooks.mockResolvedValue(false)
            await Promise.all([reportProblem(), reportProblem()])
            expect(tabs).toEqual([PAGE])
            expect(told).toEqual([])
        })

        it('or when looking fails', async () => {
            firefoxLooks.mockRejectedValue(new Error('An unexpected error occurred'))
            await reportProblem()
            expect(tabs).toEqual([PAGE])
        })

        it('and opens the form with the details on a Firefox from before the setting', async () => {
            firefoxLooks.mockImplementation(tooOld('contains'))
            await reportProblem()
            expect(told).toEqual([form(true)])
        })
    })
})

it('popup.ts leaves the asking to report-button.ts', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/src/popup.ts'), 'utf8')
    expect(source).toContain("text: 'Report a problem', onclick: () => void reportProblem()")
    expect(source).toContain("text: 'Open the report form', onclick: () => void askThenReport()")
    expect(source).not.toMatch(/api\.permissions|open-report/)
})
