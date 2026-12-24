// The personal archive's store (archive-store.ts) on a stand-in IndexedDB,
// and its part of the background (archive-background.ts) against the
// stand-in browser (browser.ts): what an x.com tab may send, the count,
// "Check them", and the settings.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { USER_READS_CAP } from '../../src/src/account-check'
import { archivePageMessage, archiveSettings, archiveView, clearArchiveNow, noteTabUrl, pruneArchiveNow, setArchive, VISIT_BYTES } from '../../src/src/archive-background'
import { MAX_READS_PER_CLICK } from '../../src/src/archive-check'
import { readPost, type PageCopy, type PostRecord, type Role } from '../../src/src/archive-copy'
import { archiveUsage, clearArchive, closeArchiveStore, copiesOnPage, dropCopies, keepCopies, MAX_PAGES, pruneArchive, TAKEN_DOWN_DAYS } from '../../src/src/archive-store'
import { claimCheck, releaseCheck } from '../../src/src/busy'
import { getLogLines } from '../../src/src/diaglog'
import { statusSummary } from '../../src/src/report'
import { DAY, HOUR, MINUTE } from '../../src/src/store'
import { fakeBrowser } from './browser'
import { detailAnswer, fixture, hiddenAnswer, IDS, ok, tweetEntry, xTweet, type TweetOpts } from './helpers'

const browser = fakeBrowser()

// Runs `work` to its end: IndexedDB's own tasks (real setImmediate) and the
// faked timers (the reads' pacing) both move on
async function settle<T>(work: Promise<T>): Promise<T> {
    let done = false
    work.then(
        () => (done = true),
        () => (done = true),
    )
    for (let i = 0; i < 5000 && !done; i++) {
        await new Promise(r => setImmediate(r))
        if (!done) await vi.advanceTimersByTimeAsync(100)
    }
    return work
}
// Moves both on until `ready` holds
async function until(ready: () => boolean) {
    for (let i = 0; i < 5000 && !ready(); i++) {
        await new Promise(r => setImmediate(r))
        await vi.advanceTimersByTimeAsync(100)
    }
}

const me = { userId: '200000009', screenName: 'you', at: 0 }
// a tab of its own for each test: the background remembers where tabs were
let TAB = 5
const F = IDS.listedParent
const R1 = '1900000000000000006'
const LATE = '1900000000000000050'
const LATE2 = '1900000000000000051'

const record = (id: string, o: TweetOpts = {}): PostRecord => {
    const p = readPost(xTweet(id, o))
    if (!p) throw new Error('no record')
    return p
}
const reply = (id: string, seen: number, o: TweetOpts = {}): PageCopy => ({ ...record(id, { replyTo: F, conv: F, ...o }), role: 'reply', seen })
const at = (id: string, role: Role, seen: number, o: TweetOpts = {}): PageCopy => ({ ...record(id, { conv: F, ...o }), role, seen })

// An x.com tab on a post's page, on the browser's main cookies
const urlOf = (post: string) => `https://x.com/writer/status/${post}`
const fromTab = (url = urlOf(F), tab: object = {}): chrome.runtime.MessageSender => ({ tab: { id: TAB, url, incognito: false, active: true, windowId: 1, ...tab } as any, url })
const send = (msg: object, sender = fromTab()) => settle(archivePageMessage({ pageUserId: me.userId, post: F, ...msg }, sender) as Promise<any>)
const keep = (copies: PageCopy[], extra: object = {}, sender?: chrome.runtime.MessageSender) => send({ action: 'archive-keep', conversationId: F, copies, ...extra }, sender)
const count = (showing: string[] = [], extra: object = {}, sender?: chrome.runtime.MessageSender) => send({ action: 'archive-count', showing, ...extra }, sender)

const turnOn = (days = 30) => (browser.store.archive = { on: true, days, resetAt: 0 })

beforeEach(() => {
    // IndexedDB's own scheduling stays real; reads' pacing and the clock are faked
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    browser.reset()
    browser.store.me = structuredClone(me)
    TAB++
    closeArchiveStore()
    ;(globalThis as any).indexedDB = new IDBFactory()
})
afterEach(() => {
    vi.useRealTimers()
})

describe('the store', () => {
    it('keeps copies by the page they were read on, and adds up their count and size', async () => {
        const now = Date.now()
        const kept = await keepCopies([reply(LATE, now), reply(LATE2, now)], F, me.userId)
        expect(kept.kept).toBe(2)
        const copies = await copiesOnPage(F)
        expect(copies.map(c => c.id).sort()).toEqual([LATE, LATE2])
        expect(copies[0]).toMatchObject({ readerId: me.userId, pages: [{ post: F, role: 'reply' }], pageIds: [F], keptAt: now, lastSeen: now })
        expect(copies[0]).not.toHaveProperty('seen')
        expect(copies[0]).not.toHaveProperty('role')
        const usage = await archiveUsage()
        expect(usage.copies).toBe(2)
        expect(usage.bytes).toBe(copies.reduce((n, c) => n + c.bytes, 0))
        expect(await copiesOnPage(R1)).toEqual([])
    })

    it('takes the words of the latest read, keeps when it was first kept, and remembers each page', async () => {
        const t = Date.now() - HOUR
        await keepCopies([reply(LATE, t, { text: 'first' })], F, me.userId)
        await keepCopies([{ ...reply(LATE, t + MINUTE, { text: 'later' }), role: 'deeper' }], R1, me.userId)
        // an older read arriving late changes nothing but the pages
        await keepCopies([reply(LATE, t - MINUTE, { text: 'older' })], '1900000000000000099', me.userId)
        const [c] = await copiesOnPage(F)
        expect(c).toMatchObject({ text: 'later', keptAt: t - MINUTE, lastSeen: t + MINUTE })
        expect(c.pages).toEqual([
            { post: '1900000000000000099', role: 'reply' },
            { post: R1, role: 'deeper' },
            { post: F, role: 'reply' },
        ])
        expect((await archiveUsage()).copies).toBe(1)
    })

    it('remembers at most MAX_PAGES pages for a copy', async () => {
        const t = Date.now()
        for (let i = 0; i < MAX_PAGES + 3; i++) await keepCopies([reply(LATE, t + i)], String(1900000000000000100n + BigInt(i)), me.userId)
        const [c] = await copiesOnPage(String(1900000000000000100n + BigInt(MAX_PAGES + 2)))
        expect(c.pages).toHaveLength(MAX_PAGES)
        expect(await copiesOnPage(String(1900000000000000100n))).toEqual([])
    })

    it("lets a post's newer version replace the older one's copy, never the other way", async () => {
        const t = Date.now() - HOUR
        await keepCopies([reply(LATE, t, { text: 'before the edit' })], F, me.userId)
        // the edit, read on another page
        await keepCopies([{ ...reply(LATE2, t + MINUTE, { text: 'after the edit', edits: [LATE, LATE2] }) }], R1, me.userId)
        let copies = await copiesOnPage(F)
        expect(copies.map(c => [c.id, c.text])).toEqual([[LATE2, 'after the edit']])
        expect(copies[0].pages.map(p => p.post)).toEqual([R1, F])
        expect(copies[0].keptAt).toBe(t)
        // the older version seen again later doesn't come back
        await keepCopies([reply(LATE, t + 2 * MINUTE, { edits: [LATE, LATE2] })], F, me.userId)
        copies = await copiesOnPage(F)
        expect(copies.map(c => c.id)).toEqual([LATE2])
        expect((await archiveUsage()).copies).toBe(1)
    })

    it("lets a newer version replace only its own author's copy in the same conversation, and each version once", async () => {
        const t = Date.now() - HOUR
        const other = '1900000000000000060'
        const otherAuthor = '1900000000000000061'
        await keepCopies([reply(LATE, t, { text: 'kept' })], F, me.userId)
        // a page's version lists are its word: one from another conversation,
        // or by another author, that names LATE replaces nothing
        await keepCopies([{ ...record(other, { replyTo: R1, conv: R1, edits: [LATE, other] }), role: 'reply', seen: t + MINUTE }], R1, me.userId)
        await keepCopies([reply(otherAuthor, t + MINUTE, { user: '200000077', handle: 'other', edits: [LATE, otherAuthor] })], F, me.userId)
        expect((await copiesOnPage(F)).map(c => c.id).sort()).toEqual([LATE, otherAuthor])
        // a version named twice comes off the totals once
        await keepCopies([reply(LATE2, t + 2 * MINUTE, { edits: [LATE, LATE, LATE2] })], F, me.userId)
        const copies = [...(await copiesOnPage(F)), ...(await copiesOnPage(R1))]
        expect(copies.map(c => c.id).sort()).toEqual([LATE2, other, otherAuthor].sort())
        expect(await archiveUsage()).toEqual({ copies: 3, bytes: copies.reduce((n, c) => n + c.bytes, 0) })
    })

    it('keeps a dropped post out unless it was read after the drop', async () => {
        const t = Date.now() - HOUR
        await keepCopies([reply(LATE, t)], F, me.userId)
        expect(await dropCopies([LATE, LATE], t + MINUTE)).toBe(1)
        expect(await copiesOnPage(F)).toEqual([])
        expect(await archiveUsage()).toEqual({ copies: 0, bytes: 0 })
        await keepCopies([reply(LATE, t + MINUTE)], F, me.userId)
        expect(await copiesOnPage(F)).toEqual([])
        await keepCopies([reply(LATE, t + 2 * MINUTE)], F, me.userId)
        expect((await copiesOnPage(F)).map(c => c.id)).toEqual([LATE])
    })

    it('prunes by age, then the longest unseen to fit the cap, and old drop marks', async () => {
        const now = Date.now()
        await keepCopies([reply(R1, now - 31 * DAY), reply(LATE, now - 2 * DAY), reply(LATE2, now - HOUR)], F, me.userId)
        await dropCopies(['1900000000000000077'], now - (TAKEN_DOWN_DAYS + 1) * DAY)
        const [late] = (await copiesOnPage(F)).filter(c => c.id === LATE2)
        expect(await pruneArchive(30, late.bytes, now)).toEqual({ byAge: 1, bySize: 1 })
        expect((await copiesOnPage(F)).map(c => c.id)).toEqual([LATE2])
        expect(await archiveUsage()).toEqual({ copies: 1, bytes: late.bytes })
        // the old drop mark went: a read from before it keeps again
        await keepCopies([reply('1900000000000000077', now - 200 * DAY)], F, me.userId)
        expect((await copiesOnPage(F)).length).toBe(2)
        await clearArchive()
        expect(await archiveUsage()).toEqual({ copies: 0, bytes: 0 })
    })
})

describe('what an x.com tab may send', () => {
    it('keeps nothing while the archive is off, as it is at first', async () => {
        expect(await archiveSettings()).toEqual({ on: false, days: 30, resetAt: 0 })
        expect(await keep([reply(LATE, Date.now())])).toEqual({ ok: false })
        expect(await count()).toEqual({ ok: false })
        expect(await send({ action: 'archive-state' })).toEqual({ on: false })
        expect(await archiveUsage()).toEqual({ copies: 0, bytes: 0 })
    })

    it('notes where a tab was only while on, and forgets it when turned off', async () => {
        const now = Date.now()
        // off: the tab's move from the post isn't noted, so a late keep from it doesn't count
        await settle(noteTabUrl(TAB, urlOf(F)))
        await settle(noteTabUrl(TAB, urlOf(R1)))
        turnOn()
        expect(await keep([reply(LATE, now)], {}, fromTab(urlOf(R1)))).toEqual({ ok: false })
        // on: a keep from the post it left within the minute counts
        await settle(noteTabUrl(TAB, urlOf(F)))
        await settle(noteTabUrl(TAB, urlOf(R1)))
        expect(await keep([reply(LATE, now)], {}, fromTab(urlOf(R1)))).toEqual({ ok: true, kept: 1 })
        // turned off, where it was goes
        await settle(noteTabUrl(TAB, urlOf(F)))
        await settle(noteTabUrl(TAB, urlOf(R1)))
        await settle(setArchive({ on: false }))
        await settle(setArchive({ on: true }))
        expect(await keep([reply(LATE2, Date.now())], {}, fromTab(urlOf(R1)))).toEqual({ ok: false })
    })

    it('keeps what a page on the post sends, and counts what that page no longer shows', async () => {
        turnOn()
        const now = Date.now()
        expect(await send({ action: 'archive-state' })).toEqual({ on: true })
        expect(await keep([at(F, 'post', now), reply(LATE, now), reply(LATE2, now), { ...reply(R1, now, { replyTo: LATE }), role: 'deeper' }])).toEqual({ ok: true, kept: 4 })
        expect(await count([F, LATE, LATE2, R1])).toEqual({ ok: true, count: 0, replies: 0 })
        // a reply to a reply isn't counted
        expect(await count([F])).toEqual({ ok: true, count: 2, replies: 2 })
        // the post itself isn't one of its replies
        expect(await count([LATE])).toEqual({ ok: true, count: 2, replies: 1 })
        // a copy that knows its post's later versions isn't counted while the page shows one
        await keep([reply('1900000000000000049', now, { edits: ['1900000000000000049', '1900000000000000052'] })])
        expect(await count([F, LATE, LATE2])).toEqual({ ok: true, count: 1, replies: 1 })
        expect(await count([F, LATE, LATE2, '1900000000000000052'])).toEqual({ ok: true, count: 0, replies: 0 })
    })

    it("refuses a tab that isn't on the post, isn't the user's, or isn't on the main cookies", async () => {
        turnOn()
        const now = Date.now()
        const copies = [reply(LATE, now)]
        expect(await keep(copies, {}, fromTab(urlOf(R1)))).toEqual({ ok: false })
        expect(await keep(copies, {}, fromTab(urlOf(F), { incognito: true }))).toEqual({ ok: false })
        expect(await keep(copies, {}, fromTab(urlOf(F), { cookieStoreId: 'firefox-container-1' }))).toEqual({ ok: false })
        expect(await keep(copies, {}, { url: urlOf(F) })).toEqual({ ok: false })
        expect(await keep(copies, { pageUserId: '200000077' })).toEqual({ ok: false })
        expect(await keep(copies, { post: 'not-an-id' })).toEqual({ ok: false })
        expect(await keep(copies, { conversationId: undefined })).toEqual({ ok: false })
        browser.store.connect_pending = { started: Date.now(), main: [], mainUserId: me.userId }
        expect(await keep(copies)).toEqual({ ok: false })
        delete browser.store.connect_pending
        browser.store.user_status = { state: 'other_account', at: Date.now() }
        expect(await keep(copies)).toEqual({ ok: false })
        expect(await send({ action: 'archive-state' }, fromTab(urlOf(F), { incognito: true }))).toEqual({ on: false })
        expect(await archiveUsage()).toEqual({ copies: 0, bytes: 0 })
    })

    it("goes by the tab's address, which follows X's moves between pages, not the one its page loaded at", async () => {
        turnOn()
        const copies = [reply(LATE, Date.now())]
        // loaded on the post, then moved home without a load
        expect(await keep(copies, {}, fromTab(urlOf(F), { url: 'https://x.com/home' }))).toEqual({ ok: false })
        // loaded at home, then moved to the post
        expect(await keep(copies, {}, fromTab('https://x.com/home', { url: urlOf(F) }))).toEqual({ ok: true, kept: 1 })
    })

    it("takes a page's last keeps for a minute after it moved on to another post", async () => {
        turnOn()
        const now = Date.now()
        expect(await count([], {}, fromTab(urlOf(F)))).toMatchObject({ ok: true })
        // the tab is on R1's page now
        expect(await count([], { post: R1 }, fromTab(urlOf(R1)))).toMatchObject({ ok: true })
        expect(await keep([reply(LATE, now)], {}, fromTab(urlOf(R1)))).toEqual({ ok: true, kept: 1 })
        vi.advanceTimersByTime(MINUTE + 1000)
        expect(await keep([reply(LATE2, now)], {}, fromTab(urlOf(R1)))).toEqual({ ok: false })
    })

    it("never keeps the user's own posts, posts out of the chain, or reads from before the last turn-on", async () => {
        const before = Date.now()
        await settle(setArchive({ on: true }))
        const resetAt = (await archiveSettings()).resetAt
        expect(resetAt).toBeGreaterThanOrEqual(before)
        const kept = await keep([
            reply(LATE, resetAt, { user: me.userId, handle: 'you' }),
            reply(LATE2, resetAt, { replyTo: R1 }),
            reply(R1, resetAt - 1),
            reply('1900000000000000052', resetAt),
        ])
        expect(kept).toEqual({ ok: true, kept: 1 })
        expect((await copiesOnPage(F)).map(c => c.id)).toEqual(['1900000000000000052'])
    })

    it('refuses a message of more than MAX_PER_MESSAGE posts, and keeps a visit under its size', async () => {
        turnOn()
        const now = Date.now()
        const big = (i: number) => reply(String(1900000000000000100n + BigInt(i)), now, { text: 'w'.repeat(30000) })
        expect(await keep(Array.from({ length: 101 }, (_, i) => big(i)))).toEqual({ ok: false })
        const first = await keep(Array.from({ length: 100 }, (_, i) => big(i)))
        expect(first.kept).toBeGreaterThan(50)
        expect(first.kept).toBeLessThan(100)
        expect((await archiveUsage()).copies).toBe(first.kept)
        expect(first.kept * 30000).toBeLessThanOrEqual(VISIT_BYTES)
        // the visit is full: nothing more from it
        expect(await keep([big(200)])).toEqual({ ok: true, kept: 0 })
    })

    it('counts only copies the signed-in account read, within the days kept', async () => {
        turnOn(7)
        const now = Date.now()
        await keepCopies([reply(LATE, now - 8 * DAY), reply(LATE2, now - DAY)], F, me.userId)
        await keepCopies([reply(R1, now - DAY)], F, '200000077')
        expect(await count([F])).toEqual({ ok: true, count: 1, replies: 1 })
    })

    it('counts for at most 200 posts an hour, so a page script asking about many threads gets nowhere', async () => {
        turnOn()
        // the posts earlier tests counted are an hour old
        vi.advanceTimersByTime(HOUR)
        const posts = Array.from({ length: 201 }, (_, i) => String(1900000000000000400n + BigInt(i)))
        for (const p of posts.slice(0, 200)) expect(await count([], { post: p }, fromTab(urlOf(p)))).toEqual({ ok: true, count: 0, replies: 0 })
        expect(await count([], { post: posts[200] }, fromTab(urlOf(posts[200])))).toEqual({ ok: false })
        // a post counted already still is
        expect(await count([], { post: posts[0] }, fromTab(urlOf(posts[0])))).toEqual({ ok: true, count: 0, replies: 0 })
        vi.advanceTimersByTime(HOUR)
        expect(await count([], { post: posts[200] }, fromTab(urlOf(posts[200])))).toEqual({ ok: true, count: 0, replies: 0 })
    })
})

describe('"Check them" in the background', () => {
    const listToEnd = {
        [`user TweetDetail:${F}:`]: ok(fixture('listed_thread')),
        [`user TweetDetail:${F}:cursor-1`]: ok(fixture('missing_parent_bottom')),
    }
    const ownPage = (result: any) => ok(detailAnswer(tweetEntry(xTweet(F)), tweetEntry(result)))
    const check = (showing: string[] = [F]) => send({ action: 'archive-check', showing })

    it('checks as the user, sends only what a result shows, and drops a deleted copy', async () => {
        turnOn()
        const now = Date.now()
        await keep([at(F, 'post', now), reply(R1, now), reply(LATE, now, { text: 'kept words' }), reply(IDS.deletedReply, now)])
        browser.answer({
            ...listToEnd,
            [`user TweetDetail:${LATE}:`]: ownPage(xTweet(LATE, { replyTo: F, conv: F, text: 'served now' })),
            [`user TweetDetail:${IDS.deletedReply}:`]: ok(fixture('deleted_direct')),
            [`user ModeratedTimeline:${F}:`]: ok(hiddenAnswer([xTweet(LATE, { replyTo: F, conv: F, text: 'served now' })])),
        })
        const r = await check()
        expect(r.ok).toBe(true)
        expect(r.more).toBe(0)
        const byFinding = Object.fromEntries(r.results.map((x: any) => [x.finding, x]))
        expect(Object.keys(byFinding).sort()).toEqual(['gone', 'hidden', 'listed'])
        expect(byFinding.hidden.post).toEqual({
            name: 'A Writer',
            screenName: 'writer',
            text: 'served now',
            counts: { replies: 1, reposts: 2, likes: 3 },
            createdAt: Date.UTC(2026, 0, 5, 12),
        })
        // no ids, and no words for a result that shows none
        expect(JSON.stringify(r.results)).not.toMatch(/1900000000000000050|1000000000000000021/)
        expect(byFinding.listed.post).toBeUndefined()
        expect(byFinding.gone.post).toBeUndefined()
        // every read went as the user
        expect(browser.fetched.every(k => k.startsWith('user '))).toBe(true)
        expect((await copiesOnPage(F)).map(c => c.id).sort()).toEqual([F, LATE, R1].sort())
        // the log has the reads' hourly count and nothing of what was read
        const log = (await getLogLines()).join('\n')
        expect(log).not.toMatch(/1900000000000000050|1000000000000000011|writer|served now|kept words/)
    })

    it('says a post is from an account X suspended with none of its words, and keeps its copy', async () => {
        turnOn()
        const now = Date.now()
        await keep([reply(LATE, now, { text: 'kept words' })])
        browser.answer({ ...listToEnd, [`user TweetDetail:${LATE}:`]: ok(detailAnswer(tweetEntry({ __typename: 'TweetUnavailable', reason: 'Suspended' }, LATE))) })
        const r = await check()
        expect(r.results).toEqual([{ role: 'reply', finding: 'suspended', readAt: now }])
        expect(JSON.stringify(r)).not.toContain('kept words')
        expect((await copiesOnPage(F)).map(c => c.id)).toEqual([LATE])
    })

    it("checks the posts it hasn't reached first, so Check again gets to the rest, then goes around", async () => {
        turnOn()
        const now = Date.now()
        // a post of its own, out of the other tests' checks
        const P = '1900000000000000500'
        const ids = Array.from({ length: 12 }, (_, i) => String(1900000000000000501n + BigInt(i)))
        const sender = fromTab(urlOf(P))
        expect(await keep(ids.map(id => reply(id, now, { replyTo: P, conv: P })), { post: P, conversationId: P }, sender)).toEqual({ ok: true, kept: 12 })
        const routes: Record<string, any> = {
            [`user TweetDetail:${P}:`]: ok(detailAnswer(tweetEntry(xTweet(P, { conv: P })))),
            [`user ModeratedTimeline:${P}:`]: ok(fixture('hidden_empty')),
        }
        for (const id of ids) routes[`user TweetDetail:${id}:`] = ok(detailAnswer(tweetEntry(xTweet(P, { conv: P })), tweetEntry(xTweet(id, { replyTo: P, conv: P }))))
        browser.answer(routes)
        // the posts each click opened, in order
        const opened = () => browser.fetched.filter(k => ids.some(id => k === `user TweetDetail:${id}:`)).map(k => k.split(':')[1])
        const click = async () => {
            const before = opened().length
            const r = await send({ action: 'archive-check', post: P, showing: [P] }, sender)
            expect(r).toMatchObject({ ok: true, more: 2 })
            expect(r.results.every((x: any) => x.finding === 'not_listed')).toBe(true)
            return opened().slice(before)
        }
        const newestFirst = [...ids].reverse()
        expect(await click()).toEqual(newestFirst.slice(0, 10))
        // the two the first click didn't reach, then the newest of the rest
        expect(await click()).toEqual([...newestFirst.slice(10), ...newestFirst.slice(0, 8)])
        // every post reached: around again
        expect(await click()).toEqual(newestFirst.slice(0, 10))
    })

    it('refuses while another check runs, past the read budget, or when X is refusing the user', async () => {
        turnOn()
        const now = Date.now()
        await keep([reply(LATE, now)])
        expect(claimCheck('account')).toBe(true)
        expect(await check()).toEqual({ ok: false, error: 'already_checking' })
        releaseCheck('account')
        browser.store.read_log = { user: Array(USER_READS_CAP - MAX_READS_PER_CLICK + 1).fill(Date.now()) }
        expect(await check()).toEqual({ ok: false, error: 'read_limit' })
        delete browser.store.read_log
        browser.store.user_status = { state: 'signed_out', at: Date.now() }
        expect(await check()).toEqual({ ok: false, error: 'user_trouble' })
        expect(browser.fetched).toEqual([])
    })

    it('holds the account check off while it runs', async () => {
        turnOn()
        const now = Date.now()
        await keep([reply(LATE, now)])
        let release!: () => void
        browser.answer({ [`user TweetDetail:${F}:`]: () => new Promise(r => (release = () => r(ok(fixture('listed_thread'))))) as any })
        const running = archivePageMessage({ action: 'archive-check', pageUserId: me.userId, post: F, showing: [F] }, fromTab()) as Promise<any>
        await until(() => browser.fetched.length > 0)
        expect(claimCheck('account')).toBe(false)
        release()
        await settle(running)
        expect(claimCheck('account')).toBe(true)
        releaseCheck('account')
    })

    it('stops when the archive is turned off midway, and says why', async () => {
        turnOn()
        const now = Date.now()
        await keep([reply(LATE, now), reply(LATE2, now)])
        browser.answer({
            [`user TweetDetail:${F}:`]: () => {
                browser.store.archive = { ...browser.store.archive, on: false }
                return ok(fixture('listed_thread'))
            },
        })
        const r = await check()
        expect(r.stop).toBe('turned_off')
        expect(r.results.every((x: any) => x.finding === 'unknown' && !x.post)).toBe(true)
        expect(browser.fetched).toHaveLength(1)
    })

    // the post pages these use are their own, out of the other tests' checks
    const listOf = (post: string) => ok(detailAnswer(tweetEntry(xTweet(post, { conv: post }))))
    // X serves it as a reply elsewhere: it shows on its own page
    const showsElsewhere = (id: string, post: string) => ok(detailAnswer(tweetEntry(xTweet(id, { replyTo: R1, conv: post }))))
    const keepOn = (post: string, ids: string[]) => keep(ids.map(id => reply(id, Date.now(), { replyTo: post, conv: post })), { post, conversationId: post }, fromTab(urlOf(post)))
    const checkOn = (post: string) => send({ action: 'archive-check', post, showing: [post] }, fromTab(urlOf(post)))
    const openedOf = (ids: string[]) => () => browser.fetched.filter(k => ids.some(id => k === `user TweetDetail:${id}:`)).map(k => k.split(':')[1])

    it("remembers the posts a check couldn't say about too, so two records it can't read don't stop every click", async () => {
        turnOn()
        const P = '1900000000000000550'
        const [Y, X2, X1] = ['1900000000000000551', '1900000000000000552', '1900000000000000553']
        expect(await keepOn(P, [Y, X2, X1])).toEqual({ ok: true, kept: 3 })
        const unreadable = (id: string) => ok(detailAnswer(tweetEntry({ __typename: 'TweetInSomeNewShape' }, id)))
        browser.answer({
            [`user TweetDetail:${P}:`]: listOf(P),
            [`user TweetDetail:${X1}:`]: unreadable(X1),
            [`user TweetDetail:${X2}:`]: unreadable(X2),
            [`user TweetDetail:${Y}:`]: showsElsewhere(Y, P),
        })
        const opened = openedOf([Y, X2, X1])
        expect((await checkOn(P)).stop).toBe('failing')
        expect(opened()).toEqual([X1, X2])
        // the one the stop left first, then the one past it, then the one that couldn't say
        const again = await checkOn(P)
        expect(opened().slice(2)).toEqual([X2, Y, X1])
        expect(again.results.map((r: any) => r.finding)).toEqual(['unknown', 'shows', 'unknown'])
        expect(again.stop).toBeUndefined()
    })

    it('forgets what a check reached when the archive is turned off while it runs', async () => {
        turnOn()
        const P = '1900000000000000600'
        const [B, A] = ['1900000000000000601', '1900000000000000602']
        await keepOn(P, [B, A])
        let first = true
        browser.answer({
            [`user TweetDetail:${P}:`]: listOf(P),
            // turned off in the popup while A's page is read
            [`user TweetDetail:${A}:`]: async () => {
                if (first) {
                    first = false
                    await setArchive({ on: false })
                }
                return showsElsewhere(A, P)
            },
            [`user TweetDetail:${B}:`]: showsElsewhere(B, P),
        })
        const opened = openedOf([A, B])
        expect((await checkOn(P)).stop).toBe('turned_off')
        expect(opened()).toEqual([A])
        await settle(setArchive({ on: true }))
        await checkOn(P)
        // A wasn't remembered as reached: newest first again
        expect(opened().slice(1)).toEqual([A, B])
    })

    it('forgets what a check reached when the copies are cleared while it runs', async () => {
        turnOn()
        const P = '1900000000000000650'
        const [C, B, A] = ['1900000000000000651', '1900000000000000652', '1900000000000000653']
        await keepOn(P, [B, A])
        let first = true
        browser.answer({
            [`user TweetDetail:${P}:`]: listOf(P),
            [`user TweetDetail:${A}:`]: async () => {
                if (first) {
                    first = false
                    await clearArchiveNow()
                }
                return showsElsewhere(A, P)
            },
            [`user TweetDetail:${B}:`]: showsElsewhere(B, P),
            [`user TweetDetail:${C}:`]: showsElsewhere(C, P),
        })
        const opened = openedOf([A, B, C])
        await checkOn(P)
        expect(opened()).toEqual([A, B])
        // read again after the clear, with one more
        expect(await keepOn(P, [C, B, A])).toEqual({ ok: true, kept: 3 })
        await checkOn(P)
        // what the first check reached went with the clear: newest first, not C first
        expect(opened().slice(2)).toEqual([A, B, C])
    })

    // last in this block: its 26 paced reads put the reads after it behind
    it('checks the rest on the next click when the first ten end "unknown" each time', async () => {
        turnOn()
        const P = '1900000000000000700'
        const ids = Array.from({ length: 12 }, (_, i) => String(1900000000000000701n + BigInt(i)))
        await keepOn(P, ids)
        // the post's hidden replies run past the two pages a check reads
        const others = (from: number) => Array.from({ length: 20 }, (_, i) => xTweet(String(1900000000000000800n + BigInt(from + i)), { replyTo: P, conv: P }))
        const routes: Record<string, any> = {
            [`user TweetDetail:${P}:`]: listOf(P),
            [`user ModeratedTimeline:${P}:`]: ok(hiddenAnswer(others(0), 'h2')),
            [`user ModeratedTimeline:${P}:h2`]: ok(hiddenAnswer(others(20), 'h3')),
        }
        for (const id of ids) routes[`user TweetDetail:${id}:`] = ok(detailAnswer(tweetEntry(xTweet(P, { conv: P })), tweetEntry(xTweet(id, { replyTo: P, conv: P }))))
        browser.answer(routes)
        const opened = openedOf(ids)
        const newestFirst = [...ids].reverse()
        const first = await checkOn(P)
        expect(first).toMatchObject({ ok: true, more: 2 })
        expect(first.results.every((r: any) => r.finding === 'unknown')).toBe(true)
        expect(opened()).toEqual(newestFirst.slice(0, 10))
        await checkOn(P)
        // the two left, before the ten that couldn't say
        expect(opened().slice(10, 12)).toEqual(newestFirst.slice(10))
    })
})

describe('the settings', () => {
    it("turns on and off, starting afresh each time, and tells x.com's tabs", async () => {
        browser.openTabs.push({ id: TAB, url: urlOf(F), active: true, windowId: 1 }, { id: 6, url: 'https://example.com/', active: false, windowId: 1 })
        browser.pinged.add(TAB)
        const sent: any[] = []
        const sendMessage = (globalThis as any).chrome.tabs.sendMessage
        ;(globalThis as any).chrome.tabs.sendMessage = async (id: number, msg: any) => {
            sent.push([id, msg.action])
            return sendMessage(id, msg)
        }
        try {
            await settle(setArchive({ on: true }))
            const on = await archiveSettings()
            expect(on).toMatchObject({ on: true, days: 30 })
            expect(sent).toEqual([[TAB, 'archive-changed']])
            vi.advanceTimersByTime(MINUTE)
            await settle(setArchive({ days: 90 }))
            expect(await archiveSettings()).toEqual({ ...on, days: 90 })
            await settle(setArchive({ on: false, days: 12 }))
            const off = await archiveSettings()
            expect(off).toMatchObject({ on: false, days: 90 })
            expect(off.resetAt).toBeGreaterThanOrEqual(on.resetAt + MINUTE)
        } finally {
            ;(globalThis as any).chrome.tabs.sendMessage = sendMessage
        }
    })

    it('prunes at once to fewer days, clears everything, and shows the usage', async () => {
        turnOn(90)
        const now = Date.now()
        await keepCopies([reply(LATE, now - 10 * DAY), reply(LATE2, now - HOUR)], F, me.userId)
        await settle(setArchive({ days: 7 }))
        expect((await copiesOnPage(F)).map(c => c.id)).toEqual([LATE2])
        const view = await settle(archiveView())
        expect(view).toMatchObject({ on: true, days: 7, usage: { copies: 1 } })
        vi.advanceTimersByTime(MINUTE)
        await settle(clearArchiveNow())
        expect(await archiveUsage()).toEqual({ copies: 0, bytes: 0 })
        expect((await archiveSettings()).resetAt).toBeGreaterThanOrEqual(now + MINUTE)
        // a read from before the clear, arriving now, isn't kept
        expect(await keep([reply(LATE, now)])).toEqual({ ok: true, kept: 0 })
    })

    it('prunes once a day', async () => {
        turnOn(7)
        const now = Date.now()
        await keepCopies([reply(LATE, now - 10 * DAY)], F, me.userId)
        browser.store.archive_pruned_at = now - HOUR
        await settle(pruneArchiveNow())
        expect((await archiveUsage()).copies).toBe(1)
        browser.store.archive_pruned_at = now - DAY
        await settle(pruneArchiveNow())
        expect((await archiveUsage()).copies).toBe(0)
    })

    it("puts only whether it's on in a problem report", async () => {
        const off = await settle(statusSummary(Date.now()))
        expect(off).toContain('Posts you read: off')
        turnOn()
        expect(await settle(statusSummary(Date.now()))).toContain('Posts you read: on')
    })
})
