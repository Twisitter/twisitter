// The background's rounds against a stand-in browser (browser.ts): whose
// session each read carries, and what a round keeps when it can't finish.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isFinding } from '../../src/src/check'
import { applySecondAccount, disconnectSecond } from '../../src/src/connect'
import { getLogLines } from '../../src/src/diaglog'
import { accountTrouble, markSeen, notePageUser, runTick, trackByLink, updateBadge } from '../../src/src/monitor'
import { problemText, roundText } from '../../src/src/popup-words'
import { readAsSecond, readAsUser, SECOND_RULE_ID } from '../../src/src/requests'
import { DAY, HOUR, MINUTE, retryAt } from '../../src/src/store'
import { tweetDetailVariables } from '../../src/src/x-api'
import { fakeBrowser, settle } from './browser'
import { fixture, hiddenAnswer, IDS, ok, xTweet } from './helpers'

const browser = fakeBrowser()
const TOKEN = '0123456789abcdef0123456789abcdef'
const cookie = (name: string, value: string) => ({ name, value, domain: '.x.com', path: '/', secure: true, httpOnly: name === 'auth_token', hostOnly: false })
const me = { userId: IDS.authorUser, screenName: 'author', at: 0 }
const second = { screenName: 'viewer', userId: IDS.viewerUser, token: TOKEN, cookies: [cookie('auth_token', 'second-session'), cookie('ct0', 'second-csrf')], connectedAt: 0 }
const signedOut = { status: 401, json: { errors: [{ code: 32, message: 'Could not authenticate you.' }] } }

const reply = (id: string, parentId: string, authorId: string, extra: object = {}) => ({
    id,
    parentId,
    authorId,
    capturedAt: Date.now() - 5 * MINUTE,
    nextCheckAt: Date.now() - 1000,
    checks: 0,
    source: 'posted',
    ...extra,
})
// a reply its author sees listed and no one else sees anywhere (check.test.ts)
const missingAsSecond = {
    [`second TweetDetail:${IDS.missingParent}:`]: ok(fixture('missing_parent_page1')),
    [`second TweetDetail:${IDS.missingParent}:cursor-1`]: ok(fixture('missing_parent_bottom')),
    [`second ModeratedTimeline:${IDS.missingParent}:`]: ok(fixture('hidden_empty')),
    [`second TweetDetail:${IDS.missingReply}:`]: ok(fixture('missing_reply_direct')),
}
// and one its author's list leaves out as well
const missingAsAuthor = {
    [`user TweetDetail:${IDS.missingParent}:`]: ok(fixture('missing_parent_page1')),
    [`user TweetDetail:${IDS.missingParent}:cursor-1`]: ok(fixture('missing_parent_bottom')),
}

beforeEach(() => {
    vi.useFakeTimers()
    browser.reset()
    browser.store.me = structuredClone(me)
    browser.store.second_account = structuredClone(second)
})
afterEach(() => {
    vi.useRealTimers()
})

describe('replies that can’t be checked now', () => {
    it('a reply the second account wrote waits while the user’s session is down, and doesn’t hold up the rest', async () => {
        browser.store.user_status = { state: 'signed_out', at: Date.now() }
        // added by link, written by the second account, due first
        const theirs = reply('1000000000000000077', '1000000000000000076', IDS.viewerUser, { source: 'link', nextCheckAt: Date.now() - 2000 })
        const mine = reply(IDS.listedReply, IDS.listedParent, IDS.authorUser)
        browser.store.tracked = { [theirs.id]: theirs, [mine.id]: mine }
        browser.answer({ [`second TweetDetail:${IDS.listedParent}:`]: ok(fixture('listed_thread')) })
        const report = await settle(runTick())
        expect(report.checked).toEqual([expect.objectContaining({ id: IDS.listedReply, state: 'listed' })])
        // nothing as the user, whose session X stopped taking
        expect(browser.fetched).toEqual([`second TweetDetail:${IDS.listedParent}:`])
        expect(browser.store.tracked[theirs.id].nextCheckAt).toBe(theirs.nextCheckAt)
    })
})

describe('who the user is', () => {
    it('a page signed in as the second account never becomes the user, and reads as the user wait until the user is back', async () => {
        await notePageUser({ userId: IDS.viewerUser, screenName: 'viewer' })
        expect(browser.store.me).toMatchObject({ userId: IDS.authorUser, screenName: 'author' })
        expect(await accountTrouble('user')).toMatchObject({ state: 'other_account', detail: '@viewer' })

        browser.store.tracked = { [IDS.listedReply]: reply(IDS.listedReply, IDS.listedParent, IDS.authorUser) }
        browser.answer({ [`second TweetDetail:${IDS.listedParent}:`]: ok(fixture('listed_thread')) })
        await settle(runTick({ force: true }))
        // no Replies-tab read and no author view: each would carry the second
        // account's session as if it were the user's
        expect(browser.fetched.filter(k => k.startsWith('user '))).toEqual([])

        await notePageUser({ userId: IDS.authorUser, screenName: 'author' })
        expect(await accountTrouble('user')).toBeNull()
    })

    it('meanwhile, a read with the browser’s cookies that X answers doesn’t end the wait: it carried the second account’s session', async () => {
        await notePageUser({ userId: IDS.viewerUser, screenName: 'viewer' })
        browser.answer({ [`user TweetDetail:${IDS.listedReply}:`]: ok(fixture('listed_thread')) })
        expect(await settle(trackByLink(`https://x.com/author/status/${IDS.listedReply}`))).toEqual({ ok: true, id: IDS.listedReply })
        expect(await accountTrouble('user')).toMatchObject({ state: 'other_account' })
    })
})

describe('Disconnect and the header rule', () => {
    it('a Disconnect during a round: the answer for the old account isn’t kept, nothing more is read as it, and its rule stays gone', async () => {
        await applySecondAccount()
        expect(browser.rules.map(r => r.id)).toEqual([SECOND_RULE_ID])
        browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser) }
        browser.answer({
            ...missingAsSecond,
            [`second TweetDetail:${IDS.missingParent}:`]: async () => {
                // the user clicks Disconnect while X answers the first read
                await disconnectSecond()
                return signedOut
            },
        })
        const report = await settle(runTick({ only: IDS.missingReply }))
        expect(browser.fetched).toEqual([`second TweetDetail:${IDS.missingParent}:`])
        expect(report.checked).toEqual([expect.objectContaining({ state: 'unknown', stop: 'error' })])
        // that 401 was for an account no longer connected: no status for anyone
        expect(browser.store.second_status).toBeUndefined()
        expect(browser.rules).toEqual([])
    })

    it('a read for an account that’s no longer connected isn’t sent, and doesn’t bring its rule back', async () => {
        await applySecondAccount()
        await disconnectSecond()
        const answer = await settle(readAsSecond(second, 'TweetDetail', tweetDetailVariables(IDS.missingParent)))
        expect(answer.failure).toMatch(/^not sent/)
        expect(browser.fetched).toEqual([])
        expect(browser.rules).toEqual([])
    })

    it('a worker that starts with no account connected removes a rule left from before', async () => {
        browser.rules.push({ id: SECOND_RULE_ID, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'cookie', operation: 'set', value: 'old' }] }, condition: { regexFilter: 'old' } })
        delete browser.store.second_account
        await applySecondAccount()
        expect(browser.rules).toEqual([])
    })

    it('the first read after the browser restarts puts the account’s rule back', async () => {
        // session rules end with the browser; the stored account doesn't
        browser.answer({ [`second TweetDetail:${IDS.listedParent}:`]: ok(fixture('listed_thread')) })
        await settle(readAsSecond(second, 'TweetDetail', tweetDetailVariables(IDS.listedParent)))
        expect(browser.fetched).toEqual([`second TweetDetail:${IDS.listedParent}:`])
        expect(browser.rules).toEqual([
            expect.objectContaining({
                id: SECOND_RULE_ID,
                action: expect.objectContaining({ requestHeaders: [{ header: 'cookie', operation: 'set', value: 'auth_token=second-session; ct0=second-csrf' }] }),
                condition: expect.objectContaining({ regexFilter: expect.stringContaining(TOKEN) }),
            }),
        ])
    })
})

describe('a second account’s sign-in', () => {
    const signingIn = () => ({ started: Date.now(), main: [], mainUserId: IDS.authorUser })

    it('reads as the user aren’t sent while it’s open', async () => {
        browser.store.connect_pending = signingIn()
        const answer = await settle(readAsUser('TweetDetail', tweetDetailVariables(IDS.listedParent)))
        expect(answer.failure).toMatch(/^not sent/)
        expect(browser.fetched).toEqual([])
        expect(browser.store.user_status).toBeUndefined()
    })

    it('one that opens during a round: the round’s reads as the user wait, and the user’s session isn’t marked signed out', async () => {
        browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser) }
        browser.answer({
            ...missingAsSecond,
            [`second TweetDetail:${IDS.missingParent}:`]: () => {
                browser.store.connect_pending = signingIn()
                return ok(fixture('missing_parent_page1'))
            },
            // with the user's cookies out of the browser, X would say signed out
            [`user TweetDetail:${IDS.missingParent}:`]: signedOut,
        })
        await settle(runTick({ only: IDS.missingReply }))
        expect(browser.fetched.filter(k => k.startsWith('user '))).toEqual([])
        expect(browser.store.user_status).toBeUndefined()
    })

    it('a reply link added while it’s open waits', async () => {
        browser.store.connect_pending = signingIn()
        expect(await settle(trackByLink(`https://x.com/author/status/${IDS.listedReply}`))).toEqual({ ok: false, error: 'connecting' })
        expect(browser.fetched).toEqual([])
    })
})

describe('a check that can’t finish', () => {
    it('keeps the answer before it, and tries again less often each time in a row', async () => {
        const found = { state: 'probable_spam', section: 'Probable spam', authorSees: true, reads: 3, detail: 'only behind "Probable spam"', at: Date.now() - HOUR, viewer: '@viewer' }
        browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser, { capturedAt: Date.now() - 2 * DAY, last: found }) }
        browser.answer({ [`second TweetDetail:${IDS.missingParent}:`]: { status: 503 } })

        await settle(runTick({ only: IDS.missingReply }))
        let t = browser.store.tracked[IDS.missingReply]
        expect(t.last).toEqual(found)
        expect(isFinding(t.last)).toBe(true)
        expect(t.lastTry).toMatchObject({ state: 'unknown', stop: 'error' })
        expect(t.stops).toBe(1)
        expect(t.nextCheckAt - t.lastTry.at).toBe(15 * MINUTE)

        await settle(runTick({ only: IDS.missingReply }))
        t = browser.store.tracked[IDS.missingReply]
        expect(t.stops).toBe(2)
        expect(t.nextCheckAt - t.lastTry.at).toBe(30 * MINUTE)

        // one that finishes takes over, and the retries are done
        browser.answer({ ...missingAsSecond, [`user TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) })
        await settle(runTick({ only: IDS.missingReply }))
        t = browser.store.tracked[IDS.missingReply]
        expect(t.last).toMatchObject({ state: 'missing', authorSees: true })
        expect(t.lastTry).toBeUndefined()
        expect(t.stops).toBeUndefined()
    })

    it('retries go from a quarter hour to half a day, never past the next step, and end after the month', () => {
        const now = 10 * DAY
        expect(retryAt(0, 1, now) - now).toBe(15 * MINUTE)
        expect(retryAt(0, 2, now) - now).toBe(30 * MINUTE)
        expect(retryAt(0, 7, now) - now).toBe(12 * HOUR)
        // the two-week step comes first
        expect(retryAt(0, 7, 14 * DAY - HOUR)).toBe(14 * DAY)
        // past the month: seven tries in a row, then it's left
        expect(retryAt(0, 3, 40 * DAY) - 40 * DAY).toBe(HOUR)
        expect(retryAt(0, 8, 40 * DAY)).toBe(Number.MAX_SAFE_INTEGER)
    })
})

// A reply the user didn't write has no view of its writer's to go on, so its
// notification says nothing about what they see
describe('the user’s own Replies tab', () => {
    const TAB = `user UserRepliesTimeline:${IDS.authorUser}:`
    const press = () => settle(runTick({ force: true }))
    const words = (r: Awaited<ReturnType<typeof press>>) =>
        roundText(r, { me, second, userStatus: browser.store.user_status || null, secondStatus: null, tracked: Object.values(browser.store.tracked || {}) })

    it('"Check now" says when X didn’t answer for it, not that there are no replies', async () => {
        for (const [answer, tab] of [
            [{ status: 503 }, 'error'],
            [() => Promise.reject(new TypeError('Failed to fetch')), 'error'],
            [{ status: 404, json: { errors: [{ message: 'Query: Unspecified' }] } }, 'stale_client'],
            [{ status: 429 }, 'rate_limited'],
            [signedOut, 'signed_out'],
        ] as const) {
            delete browser.store.user_status
            browser.answer({ [TAB]: answer as Parameters<typeof browser.answer>[0][string] })
            const r = await press()
            expect(r).toMatchObject({ checked: [], tab })
            expect(words(r)).toMatch(/^Twisitter couldn't look for your recent replies: /)
        }
        // read, with none in it
        delete browser.store.user_status
        browser.answer({ [TAB]: ok({ data: { user: { result: { timeline: { timeline: { instructions: [] } } } } } }) })
        const r = await press()
        expect(r).not.toHaveProperty('tab')
        expect(words(r)).toMatch(/^No replies to check yet/)
    })

    it('isn’t read during a pause X asked for, which the press says, and a round by itself doesn’t', async () => {
        browser.store.user_status = { state: 'rate_limited', at: Date.now(), until: Date.now() + 9 * MINUTE }
        const r = await press()
        expect(r).toMatchObject({ checked: [], tab: 'rate_limited' })
        expect(browser.fetched).toEqual([])
        expect(words(r)).toMatch(/X asked for a pause with your own account\. Check again at about \d/)
        expect(await settle(runTick())).not.toHaveProperty('tab')
    })

    it('a pause X asks for there leaves the round’s checks as they are: X limits each kind of read by itself', async () => {
        // one its author sees listed, and one missing for its author too
        for (const [asAuthor, authorSees] of [
            [{ [`user TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) }, true],
            [missingAsAuthor, false],
        ] as const) {
            delete browser.store.user_status
            browser.notes.length = 0
            browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser, { text: 'Mine.' }) }
            browser.answer({ ...missingAsSecond, ...asAuthor, [TAB]: { status: 429 } })
            const r = await press()
            expect(r).toMatchObject({ tab: 'rate_limited', checked: [{ id: IDS.missingReply, state: 'missing' }] })
            expect(browser.store.tracked[IDS.missingReply].last).toMatchObject({ state: 'missing', authorSees })
            expect(!!r.checked[0].hidden).toBe(authorSees)
            expect(browser.notes).toHaveLength(authorSees ? 1 : 0)
            expect(browser.badge.text).toBe(authorSees ? '1' : '')
        }
    })
})

// X keeps some replies from their author's list too: those are no findings
describe('a check that can’t read its author’s view', () => {
    const same = () => ({ state: 'missing', authorSees: false, reads: 5, detail: '', at: Date.now() - HOUR, viewer: '@viewer' })
    const watch = (extra: object = {}) => (browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser, { text: 'Mine.', ...extra }) })
    const it_ = () => browser.store.tracked[IDS.missingReply]
    // each way that view goes unread: before the round, and in the check itself
    const before = (): Array<[string, object]> => [
        ['X stopped taking the user’s sign-in', { state: 'signed_out', at: Date.now() }],
        ['x.com is signed in as the second account', { state: 'other_account', at: Date.now(), detail: '@viewer' }],
        ['X asked for a pause', { state: 'rate_limited', at: Date.now(), until: Date.now() + 10 * MINUTE }],
    ]
    const during: Array<[string, { status: number; json?: unknown }]> = [
        ['X asks for a pause during the check', { status: 429 }],
        ['X stops taking the user’s sign-in during the check', signedOut],
        ['X doesn’t answer', { status: 503 }],
    ]

    it('has a reply that’s missing for its author too wait for that view, unread, however long it takes', async () => {
        for (const [why, status] of before())
            for (const how of [{}, { force: true }, { only: IDS.missingReply }]) {
                browser.reset()
                browser.store.me = structuredClone(me)
                browser.store.second_account = structuredClone(second)
                browser.store.user_status = status
                watch({ last: same(), checks: 1, capturedAt: Date.now() - 60 * DAY })
                const asItWas = structuredClone(it_())
                browser.answer({ ...missingAsSecond, ...missingAsAuthor })
                expect([why, how, (await settle(runTick(how))).checked]).toEqual([why, how, []])
                expect([why, how, browser.fetched]).toEqual([why, how, []])
                expect([why, how, it_()]).toEqual([why, how, asItWas])
                // the first round after it's back checks it, and it's news if
                // others alone don't see it now
                delete browser.store.user_status
                browser.answer({ ...missingAsSecond, [`user TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) })
                await settle(runTick())
                expect(it_().last).toMatchObject({ state: 'missing', authorSees: true })
                expect([why, how, browser.badge.text]).toEqual([why, how, '1'])
            }
    })

    it('never makes a reply that’s missing for its author too one hidden from others alone', async () => {
        for (const [why, answer] of during) {
            delete browser.store.user_status
            watch({ last: same(), checks: 1 })
            browser.answer({ ...missingAsSecond, [`user TweetDetail:${IDS.missingParent}:`]: answer })
            const r = await settle(runTick())
            expect([why, r.checked]).toEqual([why, [expect.objectContaining({ state: 'unknown', was: 'missing' })]])
            expect(r.checked[0]).not.toHaveProperty('hidden')
            // the answer before it stands, with this look beside it
            expect([why, it_().last.authorSees, it_().lastTry?.state]).toEqual([why, false, 'unknown'])
            expect([why, browser.badge.text, browser.notes.length]).toEqual([why, '', 0])
        }
        // once that view lists it, it's hidden from others, and the alert comes
        delete browser.store.user_status
        it_().nextCheckAt = Date.now() - 1000
        browser.answer({ ...missingAsSecond, [`user TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) })
        await settle(runTick())
        expect(it_().last).toMatchObject({ state: 'missing', authorSees: true })
        expect(browser.badge.text).toBe('1')
        expect(browser.notes).toEqual([{ title: 'X is hiding one of your replies', message: 'Your reply "Mine." shows for you, but others don\'t see it under the post.' }])
    })

    it('tries again soon, so what changed meanwhile isn’t left for the next step, days later or never', async () => {
        const noAnswer = { ...missingAsSecond, [`user TweetDetail:${IDS.missingParent}:`]: { status: 503 } }
        // one with a step to come, two days on, and one past the last step
        for (const age of [DAY, 60 * DAY]) {
            watch({ last: same(), checks: 5, capturedAt: Date.now() - age - MINUTE })
            const waits: number[] = []
            for (let i = 0; i < 2; i++) {
                it_().nextCheckAt = Date.now() - 1000
                browser.answer(noAnswer)
                await settle(runTick())
                waits.push((it_().nextCheckAt - it_().lastTry.at) / MINUTE)
            }
            expect([age / DAY, ...waits]).toEqual([age / DAY, 15, 30])
            // read again, it's back to the schedule
            it_().nextCheckAt = Date.now() - 1000
            browser.answer({ ...missingAsSecond, ...missingAsAuthor })
            await settle(runTick())
            expect(it_()).not.toHaveProperty('stops')
            expect(it_()).not.toHaveProperty('lastTry')
            expect(it_().last).toMatchObject({ state: 'missing', authorSees: false })
        }
    })

    it('leaves the answer of a reply the user wrote as another account standing, checked at its usual steps', async () => {
        // x.com is signed in as that other account now: this one's view can't
        // be read at all, so trying again soon would tell no more
        browser.store.me = { ...me, userId: '999', screenName: 'other' }
        watch({ last: same(), checks: 5, capturedAt: Date.now() - DAY - MINUTE })
        browser.answer(missingAsSecond)
        const r = await settle(runTick())
        expect(r.checked).toEqual([expect.objectContaining({ state: 'unknown', was: 'missing' })])
        expect(it_()).toMatchObject({ last: { state: 'missing', authorSees: false }, lastTry: { state: 'unknown' } })
        expect(it_()).not.toHaveProperty('stops')
        expect(it_().nextCheckAt).toBe(it_().capturedAt + 3 * DAY)
        expect(browser.notes).toEqual([])
    })

    it('goes on checking the others while that view is out: one known to be hidden, and one the user wrote as another account', async () => {
        for (const [extra, came] of [
            [{ last: { ...same(), authorSees: true } }, { state: 'missing', hidden: true, wasHidden: true }],
            [{ last: same(), authorId: '999' }, { state: 'unknown', was: 'missing' }],
        ]) {
            browser.store.user_status = { state: 'signed_out', at: Date.now() }
            watch({ checks: 1, ...extra })
            browser.answer(missingAsSecond)
            expect((await settle(runTick())).checked).toEqual([expect.objectContaining(came)])
        }
    })

    it('still finds what needs no such view: a reply others see, and one the post’s author hid', async () => {
        watch({ last: same(), checks: 1 })
        browser.answer({ [`second TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) })
        await settle(runTick())
        expect(it_().last).toMatchObject({ state: 'listed' })

        watch({ last: same(), checks: 1 })
        browser.answer({
            ...missingAsSecond,
            [`second ModeratedTimeline:${IDS.missingParent}:`]: ok(hiddenAnswer([xTweet(IDS.missingReply, { replyTo: IDS.missingParent })])),
            [`user TweetDetail:${IDS.missingParent}:`]: { status: 503 },
        })
        await settle(runTick())
        expect(it_().last).toMatchObject({ state: 'hidden_by_author' })
        expect(it_().last).not.toHaveProperty('authorSees')
        expect(browser.notes[browser.notes.length - 1]).toMatchObject({ title: "The post's author hid your reply" })
    })

    it('still finds one missing at its first check, or since others last saw it, without saying it shows for its author', async () => {
        for (const extra of [{}, { checks: 1, last: { ...same(), state: 'listed', authorSees: undefined } }]) {
            browser.store.user_status = { state: 'signed_out', at: Date.now() }
            delete browser.store.notified
            browser.notes.length = 0
            watch(extra)
            browser.answer(missingAsSecond)
            await settle(runTick())
            expect(it_().last).toMatchObject({ state: 'missing' })
            expect(browser.badge.text).toBe('1')
            expect(browser.notes).toEqual([{ title: 'X is hiding one of your replies', message: 'Others don\'t see your reply "Mine." under the post.' }])
        }
    })
})

describe('the notification a round sends', () => {
    it('calls the user’s own reply theirs', async () => {
        browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser, { text: 'Mine.' }) }
        browser.answer({ ...missingAsSecond, [`user TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) })
        await settle(runTick({ only: IDS.missingReply }))
        expect(browser.notes).toEqual([{ title: 'X is hiding one of your replies', message: 'Your reply "Mine." shows for you, but others don\'t see it under the post.' }])
    })

    it('calls a reply someone else wrote, added by its link, one the user watches', async () => {
        browser.store.tracked = {
            [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, '300000003', { text: 'Theirs.', screenName: 'someone', source: 'link' }),
        }
        browser.answer(missingAsSecond)
        await settle(runTick({ only: IDS.missingReply }))
        expect(browser.notes).toEqual([{ title: 'X is hiding a reply you watch', message: 'Others don\'t see the reply "Theirs." by @someone under the post.' }])
    })
})

describe('the number on the icon', () => {
    const asAuthor = { [`user TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) }
    const hidden = { ...missingAsSecond, ...asAuthor }
    // the reply's in the list for everyone, as its author sees it
    const shown = { [`second TweetDetail:${IDS.missingParent}:`]: ok(fixture('author_view_parent')) }
    const round = async (answers: Parameters<typeof browser.answer>[0]) => {
        browser.answer(answers)
        const report = await settle(runTick({ only: IDS.missingReply }))
        return report.checked[0]
    }

    it('counts the replies found hidden since the popup was last open, and one again only after others saw it in between', async () => {
        browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser) }
        expect(await round(hidden)).toMatchObject({ state: 'missing', hidden: true })
        expect(browser.badge.text).toBe('1')
        await markSeen()
        expect(browser.badge.text).toBe('')
        // still hidden, and then a check that couldn't say: nothing new
        expect(await round(hidden)).toMatchObject({ state: 'missing', hidden: true, wasHidden: true })
        expect(browser.badge.text).toBe('')
        expect(await round({ [`second TweetDetail:${IDS.missingParent}:`]: { status: 503 } })).toMatchObject({ state: 'unknown', wasHidden: true })
        expect(browser.badge.text).toBe('')
        // back in the list, then hidden again
        const back = await round(shown)
        expect(back).toMatchObject({ state: 'listed', wasHidden: true })
        expect(back).not.toHaveProperty('hidden')
        expect(browser.badge.text).toBe('')
        await round(hidden)
        expect(browser.badge.text).toBe('1')
    })

    it('leaves the ones already seen out of the count when another is found', async () => {
        const found = (id: string, extra: object = {}) => reply(id, IDS.missingParent, IDS.authorUser, { last: { state: 'missing', authorSees: true, reads: 1, detail: '', at: Date.now(), viewer: '@viewer' }, ...extra })
        const [a, b, c] = ['1900000000000000071', '1900000000000000072', '1900000000000000073']
        browser.store.tracked = { [a]: found(a, { seen: true }), [b]: found(b), [c]: reply(c, IDS.missingParent, IDS.authorUser) }
        await updateBadge()
        expect(browser.badge.text).toBe('1')
        await markSeen()
        expect(browser.badge.text).toBe('')
        // one not found hidden isn't marked as seen
        expect(Object.values(browser.store.tracked).map((t: any) => [t.id, !!t.seen])).toEqual([[a, true], [b, true], [c, false]])
    })
})

describe('a reply added by its link', () => {
    const link = (id: string) => `https://x.com/author/status/${id}`
    const add = (id: string, answer?: Parameters<typeof browser.answer>[0][string]) => {
        browser.answer(answer === undefined ? {} : { [`user TweetDetail:${id}:`]: answer })
        return settle(trackByLink(link(id)))
    }
    const s = () => ({ me, second, userStatus: browser.store.user_status || null, secondStatus: null, tracked: [] })

    it('says why it can’t be, by a code the popup has words for', async () => {
        const X = IDS.missingReply
        const outcomes: Array<[string, Awaited<ReturnType<typeof trackByLink>>]> = [
            ['not_a_post_link', await trackByLink('https://x.com/author')],
            ['not_a_post_link', await trackByLink('https://example.com/author/status/1')],
            ['no_answer', await add(X, () => Promise.reject(new TypeError('Failed to fetch')))],
            ['x_error', await add(X, { status: 503 })],
            ['stale_client', await add(X, { status: 404, json: { errors: [{ message: 'Query: Unspecified' }] } })],
            ['not_a_reply', await add(IDS.listedParent, ok(fixture('listed_thread')))],
            ['not_found', await add(IDS.deletedReply, ok(fixture('deleted_direct')))],
            ['signed_out', await add(X, signedOut)],
        ]
        for (const [code, r] of outcomes) expect(r).toEqual({ ok: false, error: code })
        // each its own words, and none of the code itself
        const words = outcomes.map(([code]) => problemText(code, 'link', s()))
        for (const [i, w] of words.entries()) {
            expect(w).not.toMatch(/That didn't work|_/)
            expect(w.endsWith('.')).toBe(true)
            if (i > 1) expect(words.indexOf(w)).toBe(i)
        }
        // a code nobody wrote words for still says what to do
        expect(problemText('some_new_code', 'link', s())).toBe("That didn't work (some_new_code). If it keeps happening, report a problem.")
    })

    it("asks X nothing during a pause X asked for, and says when it ends", async () => {
        const until = Date.now() + 9 * MINUTE
        browser.store.user_status = { state: 'rate_limited', at: Date.now(), until }
        const r = await add(IDS.missingReply, ok(fixture('missing_reply_direct')))
        expect(r).toEqual({ ok: false, error: 'rate_limited' })
        expect(browser.fetched).toEqual([])
        expect(problemText(r.error, 'link', s())).toMatch(/^X asked for a pause\. Try the link again at about \d/)
        // the answer that brings the pause says so too
        delete browser.store.user_status
        expect(await add(IDS.missingReply, { status: 429 })).toEqual({ ok: false, error: 'rate_limited' })
    })

    it('says a reply is watched already, with no read, and keeps X’s own words for the log', async () => {
        browser.store.tracked = { [IDS.missingReply]: reply(IDS.missingReply, IDS.missingParent, IDS.authorUser) }
        expect(await add(IDS.missingReply)).toEqual({ ok: true, id: IDS.missingReply, already: true })
        expect(browser.fetched).toEqual([])
        const odd = '1900000000000000074'
        expect(await add(odd, { status: 500, json: { errors: [{ code: 131, message: 'Internal error' }] } })).toEqual({ ok: false, error: 'x_error' })
        expect((await getLogLines()).join('\n')).toContain(`a reply link wasn't added (#${odd}): HTTP 500: 131 Internal error`)
    })
})
