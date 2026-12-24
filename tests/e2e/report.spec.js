// "Report a problem": twisitter.com's form, which asks the
// extension for the version, the status and the diagnostic log. They name no
// account, and never reach the form's address: the browser's history keeps
// that, and Chrome uploads a synced history. The form here is a stub that asks
// as the site's does.
import { chromium } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dev, expect, extensionPath, popupUrl, test as base } from './fixtures.js'

// A browser of this file's own: its profile stays after it closes, so its
// history can be read. No host resolves in it.
const test = base.extend({
    // eslint-disable-next-line no-empty-pattern
    profile: async ({}, use) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twisitter-report-'))
        await use(dir)
        fs.rmSync(dir, { recursive: true, force: true })
    },
    context: async ({ profile }, use) => {
        const context = await chromium.launchPersistentContext(profile, {
            channel: 'chromium',
            headless: !process.env.HEADED,
            args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND'],
        })
        await use(context)
        await context.close()
    },
})

const FORM = 'https://twisitter.com/feedback'
// This build isn't the store's, so the form's address names the extension to ask
const STUB = `<!doctype html><title>feedback</title><script>
    const id = location.hash.replace('#from=', '')
    window.ask = action => new Promise(r => chrome.runtime.sendMessage(id, { action }, a => r(chrome.runtime.lastError ? 'refused' : a)))
    window.given = ask('report-details')
</script>`

// The tabs that show the form: the only ones whose address the extension can't
// see, once the blank tab the browser starts with shows a page of its own
const formTabs = worker => worker.evaluate(async () => (await chrome.tabs.query({})).filter(t => !t.url))

// The form's page. Its tab's first load can begin before Playwright routes it,
// and then it fails, as no host resolves: that tab is loaded again.
async function formPage(context, worker) {
    let tab
    await expect.poll(async () => ([tab] = await formTabs(worker))[0]?.status, { timeout: 10000 }).toBe('complete')
    const find = () => context.pages().find(p => p.url().startsWith(FORM))
    if (!find()) await worker.evaluate(id => chrome.tabs.reload(id), tab.id)
    await expect.poll(() => !!find(), { timeout: 10000 }).toBe(true)
    return find()
}

// Pressing `button` on the popup's page, at `hash`
const fillsInTheForm = (hash, button) => async ({ context, worker, extensionId, profile }) => {
    await context.route(`${FORM}**`, route => route.fulfill({ status: 200, contentType: 'text/html', body: STUB }))
    const me = { userId: '200000009', screenName: 'zzmine', at: Date.now() }
    const second = { screenName: 'zzsecond', userId: '200000001', token: '0123456789abcdef0123456789abcdef', cookies: [], connectedAt: Date.now() }
    await dev(worker, 'set-local', { me, second_account: second, diag_log: ['11-16 20:00 installed 0.0.1'] })
    const [popup] = context.pages()
    await popup.goto(popupUrl(extensionId) + hash)
    if (hash) {
        // The page that asks has one button, and a redraw adds no second one
        await popup.evaluate(m => new Promise(r => (chrome.storage.onChanged.addListener(() => setTimeout(r)), chrome.storage.local.set({ me: { ...m, at: m.at - 1 } }))), me)
        await expect(popup.getByRole('button')).toHaveCount(1)
    }
    await popup.getByRole('button', { name: button }).dblclick() // one form, even so

    const form = await formPage(context, worker)
    const d = await form.evaluate(() => window.given)
    expect(d.v).toMatch(/^\d+\.\d+\.\d+/)
    expect(d.b).toMatch(/Chrome \d+/)
    expect(d.s).toContain('Your account: last noted on x.com')
    expect(d.s).toContain('Second account: connected')
    // the planted line, or the extension's own install line, which can land
    // after the plant and replace it
    expect(d.l).toMatch(/installed \d+\.\d+\.\d+/)
    const all = JSON.stringify(d)
    for (const secret of [me.screenName, me.userId, second.screenName, second.userId, second.token]) expect(all).not.toContain(secret)
    expect(all).not.toContain('@')
    expect(await formTabs(worker)).toHaveLength(1)

    // Given once, and the page may ask for nothing else
    expect(await form.evaluate(() => window.ask('report-details'))).toBeNull()
    for (const action of ['get-state', 'open-report', 'dev']) expect([action, await form.evaluate(a => window.ask(a), action)]).toEqual([action, 'refused'])

    await context.close() // writes the history out
    const history = new DatabaseSync(path.join(profile, 'Default', 'History'), { readOnly: true })
    const kept = history.prepare("select url from urls where url like '%twisitter.com%'").all()
    history.close()
    expect(kept.map(r => r.url)).toEqual([`${FORM}#from=${extensionId}`])
}

test('the popup’s Report a problem fills in the form, names no account, and leaves only the form’s address in the history', fillsInTheForm('', 'Report a problem'))
// where Firefox's popup goes when Firefox has a question first (report-button.ts)
test('so does the page with Firefox’s question', fillsInTheForm('#report', 'Open the report form'))
