// The popup's words (popup-words.ts): what the watched replies come to, one
// reply's result, what a button did, and why something can't be done.
import fs from 'fs'
import { describe, expect, it } from 'vitest'
import { stopText } from '../../src/src/archive-note'
import { checkReply, HIDDEN_STATES, type ReplyState } from '../../src/src/check'
import { stateLabel } from '../../src/src/describe'
import { accountStopText, clock, evidence, hiddenSince, inShort, isMine, lastCheck, linkText, listTitle, oneText, pauseText, problemText, restText, roundText, tallyOf, type Known, type Round } from '../../src/src/popup-words'
import { HOUR, MINUTE, type CheckRecord, type Tracked } from '../../src/src/store'
import { fakeRead, fixture, IDS, ok } from './helpers'

const NOW = Date.UTC(2026, 11, 21, 20, 0)
const me = { userId: IDS.authorUser, screenName: 'author' }
const second = { userId: IDS.viewerUser, screenName: 'viewer' }
const known = (extra: Partial<Known> = {}): Known => ({ me, second, userStatus: null, secondStatus: null, tracked: [], ...extra })

// a check's result, and a watched reply with it
type Result = ReplyState | 'same' | 'waiting'
const checked = (state: ReplyState, extra: Partial<CheckRecord> = {}): CheckRecord => ({
    state,
    reads: 1,
    detail: '',
    at: NOW - HOUR,
    viewer: '@viewer',
    ...(HIDDEN_STATES.has(state) ? { authorSees: true } : {}),
    ...extra,
})
let made = 0
const reply = (last?: CheckRecord, extra: Partial<Tracked> = {}): Tracked => ({
    id: String(1900000000000000100n + BigInt(++made)),
    parentId: '1',
    authorId: me.userId,
    capturedAt: NOW - HOUR,
    source: 'posted',
    nextCheckAt: NOW + HOUR,
    checks: last ? 1 : 0,
    ...(last ? { last } : {}),
    ...extra,
})
// 'same': missing for its author too
const list = (...of: Array<[Result, number]>): Tracked[] =>
    of.flatMap(([r, n]) => Array.from({ length: n }, () => reply(r === 'waiting' ? undefined : r === 'same' ? checked('missing', { authorSees: false }) : checked(r))))
// one check of a round (monitor.ts, TickReport), and twelve replies watched
const c = (state: ReplyState, extra: Partial<Round['checked'][number]> = {}) => ({ id: '1', state, ...(HIDDEN_STATES.has(state) ? { hidden: true } : {}), ...extra })
const twelve = known({ tracked: list(['listed', 12]) })
const title = (l: Tracked[], mine = true) => listTitle(tallyOf(l), mine)
const rest = (l: Tracked[], mine = true) => restText(tallyOf(l), mine)

describe("the list's title and its fold", () => {
    it('says how many are hidden, first', () => {
        expect(title(list(['missing', 1], ['listed', 11]))).toBe('1 of your 12 replies is hidden')
        expect(rest(list(['missing', 1], ['listed', 11]))).toBe('11 others show normally')
        expect(title(list(['probable_spam', 2], ['listed', 1]))).toBe('2 of your 3 replies are hidden')
        expect(rest(list(['probable_spam', 2], ['listed', 1]))).toBe('1 other shows normally')
        expect(title(list(['hidden_by_author', 1]))).toBe('Your reply is hidden')
        expect(title(list(['missing', 2]))).toBe('Both of your replies are hidden')
        expect(title(list(['missing', 3]))).toBe('All 3 of your replies are hidden')
        expect(title(list(['missing', 1], ['listed', 2]), false)).toBe('1 of the 3 replies you watch is hidden')
        expect(title(list(['missing', 3]), false)).toBe('All 3 replies you watch are hidden')
    })

    it('says none is hidden only of those a check could tell about', () => {
        expect(title(list(['listed', 12]))).toBe('None of your 12 replies are hidden')
        expect(title(list(['listed', 2]))).toBe('Neither of your replies is hidden')
        expect(title(list(['listed', 1]))).toBe("Your reply isn't hidden")
        expect(title(list(['listed', 10], ['waiting', 2]))).toBe('None of the 10 checked so far are hidden')
        expect(title(list(['listed', 1], ['unknown', 2]))).toBe("The one checked so far isn't hidden")
        expect(title(list(['waiting', 3]))).toBe('Your 3 replies are waiting for their first check')
        expect(title(list(['waiting', 1]))).toBe('Your reply is waiting for its first check')
        expect(title(list(['unknown', 1]))).toBe("Your reply couldn't be checked")
        expect(title(list(['unknown', 1], ['waiting', 1]))).toBe("Your 2 replies couldn't be checked yet")
        expect(title(list(['deleted', 1]))).toBe('Your reply was deleted')
        expect(title([])).toBe('No replies yet')
        // missing for its author too: not hidden from others alone, nor "normal"
        expect(title(list(['same', 1]))).toBe('Your reply shows the same to you and others')
        expect(title(list(['same', 1], ['listed', 4]))).toBe('4 of your 5 replies show normally')
        expect(title(list(['same', 2]))).toBe('Both of your replies show the same to you and others')
        expect(title(list(['same', 1], ['deleted', 1]))).toBe('None of your 2 replies show normally')
        // with some still to check, no word on what the rest came to
        expect(title(list(['same', 1], ['waiting', 4]))).toBe('1 of your 5 replies checked so far')
        expect(title(list(['same', 1], ['listed', 2], ['unknown', 1]), false)).toBe('3 of the 4 replies you watch checked so far')
        for (const l of [list(['waiting', 3]), list(['unknown', 1]), list(['unknown', 1], ['waiting', 1]), list(['same', 1]), list(['same', 1], ['waiting', 4])]) expect(title(l)).not.toMatch(/hidden|normally/)
    })

    it('names what the rest came to when they differ', () => {
        expect(rest(list(['missing', 1], ['listed', 1], ['waiting', 1], ['unknown', 1]))).toBe("The other 3: 1 shows normally, 1 is waiting for its first check, 1 couldn't be checked")
        expect(rest(list(['listed', 2], ['deleted', 1]))).toBe('See all 3: 2 show normally, 1 was deleted')
        expect(rest(list(['listed', 12]))).toBe('See all 12')
        expect(rest(list(['listed', 2]))).toBe('See both')
        expect(rest(list(['listed', 1]))).toBe('See it')
    })

    it("knows the user's own from one added by its link", () => {
        expect(isMine(reply(), me)).toBe(true)
        expect(isMine(reply(undefined, { authorId: '300000003', source: 'link' }), me)).toBe(false)
        // no author known: one posted here is theirs, one named by a link may not be
        expect(isMine(reply(undefined, { authorId: undefined }), me)).toBe(true)
        expect(isMine(reply(undefined, { authorId: undefined, source: 'link' }), me)).toBe(false)
    })

    it('dates the list by the newest check that said something, and a hidden reply by the first in a row to find it so', () => {
        expect(lastCheck([reply(checked('listed', { at: 5 })), reply(checked('unknown', { at: 9 })), reply()])).toBe(5)
        expect(lastCheck([reply()])).toBe(0)
        const entry = (state: ReplyState, at: number) => ({ state, at, viewer: '@viewer' })
        const t = reply(checked('missing', { at: 40 }), { history: [entry('missing', 10), entry('listed', 20), entry('probable_spam', 30), entry('missing', 40)] })
        expect(hiddenSince(t)).toBe(30)
        expect(hiddenSince(reply(checked('missing', { at: 40 })))).toBe(40)
    })
})

describe("one reply's result", () => {
    const outcomeOf = async (id: string, parentId: string, read: any) => reply({ ...(await checkReply({ id, parentId }, read)), at: NOW, viewer: '@viewer' })

    it('is one sentence for each state a check comes to', () => {
        expect(inShort(reply(checked('probable_spam')), true)).toBe('@viewer sees it only after clicking "Show probable spam".')
        expect(inShort(reply(checked('missing')), true)).toBe("@viewer doesn't see it under the post at all. It opens only from a direct link.")
        expect(inShort(reply(checked('hidden_by_author')), true)).toBe("@viewer finds it only on the post's hidden-replies page.")
        expect(inShort(reply(checked('unavailable')), true)).toBe('@viewer gets "This Post is unavailable" instead of it.')
        expect(inShort(reply(checked('missing', { authorSees: false })), true)).toMatch(/Your own view doesn't list it as usual either\.$/)
        expect(inShort(reply(checked('missing', { authorSees: false })), false)).toMatch(/Its author's view doesn't list it as usual either\.$/)
        // the label says it all
        for (const state of ['listed', 'deleted'] as const) expect(inShort(reply(checked(state)), true)).toBe('')
        expect(inShort(reply(), true)).toBe('')
    })

    // the check's own account of why it couldn't say comes from check.ts, and
    // the popup knows it by its words
    it("says in plain words why a check couldn't tell, by what the check itself reports", async () => {
        let n = 0
        const longList = async (name: string, v: any) => {
            if (name === 'ModeratedTimeline') return ok(fixture('hidden_empty'))
            if (v.focalTweetId === IDS.missingReply) return ok(fixture('missing_reply_direct'))
            const p = fixture('listed_thread')
            const entries = p.data.threaded_conversation_with_injections_v2.instructions[1].entries
            entries[1].content.items[0].item.itemContent.tweet_results.result.rest_id = String(1800000000000000000n + BigInt(++n))
            entries[entries.length - 1].content.value = `cursor-page-${n}`
            return ok(p)
        }
        const long = await outcomeOf(IDS.missingReply, IDS.listedParent, longList)
        expect(inShort(long, true)).toBe("The post has more replies than a check reads, and it wasn't among those. Twisitter tries again by itself.")

        const noPost = fakeRead({
            [`TweetDetail:${IDS.listedParent}:`]: ok(fixture('listed_thread')),
            [`TweetDetail:${IDS.listedParent}:cursor-1`]: ok(fixture('missing_parent_bottom')),
            [`ModeratedTimeline:${IDS.listedParent}:`]: ok(fixture('hidden_empty')),
            [`TweetDetail:${IDS.deletedReply}:`]: ok(fixture('deleted_direct')),
        })
        const kept = await outcomeOf(IDS.deletedReply, IDS.listedParent, noPost.read)
        expect(inShort(kept, true)).toBe("Its page shows no post: it was deleted, or X keeps it from others, and only its author's view would tell which. Twisitter tries again by itself.")

        // it was checked, and its label says so
        expect(stateLabel('unknown')).toBe("Couldn't tell")

        // one X stopped, and one that's checked no more
        expect(inShort(reply(checked('unknown', { stop: 'rate_limited' })), true)).toBe('X asked for a pause during the check. Twisitter tries again by itself.')
        // unless none is due any more, or none runs: no second account, or X stopped taking its sign-in
        expect(inShort(reply(checked('unknown', { stop: 'error', detail: 'HTTP 503' }), { nextCheckAt: Number.MAX_SAFE_INTEGER }), true)).toBe("x.com didn't answer the check, or not as it should.")
        expect(inShort(reply(checked('unknown', { stop: 'rate_limited' })), true, false)).toBe('X asked for a pause during the check.')
    })

    it('keeps the evidence apart from the sentence, and repeats none of it', () => {
        const t = reply(checked('probable_spam', { graduated: false, viewerGraduated: false, quality: 'LowQuality', authorQuality: 'HighQuality' }))
        const words = evidence(t, true)
        expect(words).toContain("It's there in Relevant order only. In Recent order it isn't there at all.")
        expect(words).toContain('X shows it to you as normal.')
        expect(words).toContain("X also holds your account back until it's sure a person runs it")
        expect(words).toContain('X was also holding @viewer back when it signed in')
        expect(words).toContain('X\'s data files it as "LowQuality", and as "HighQuality" for its author.')
        expect(words).toMatch(/Checked .+ as @viewer\.$/)
        expect(words).not.toContain(inShort(t, true))
        expect(evidence(t, false)).toContain('X shows it to its author as normal.')
        // nothing of its author's view when no check read it, and none of X's
        // holds for a reply everyone sees
        expect(evidence(reply(checked('missing', { authorSees: undefined })), true)).not.toContain('as normal')
        expect(evidence(reply(checked('listed', { graduated: false, viewerGraduated: false })), true)).not.toMatch(/hold/)
        // a check that stopped says where, in its own words
        expect(evidence(reply(checked('unknown', { stop: 'error', detail: 'HTTP 503' })), true)).toContain('(HTTP 503).')
        expect(evidence(reply(checked('missing'), { lastTry: checked('unknown', { detail: 'HTTP 503' }) }), true)).toMatch(/but that check couldn't say \(HTTP 503\)\.$/)
        expect(evidence(reply(), true)).toBe('')
    })
})

describe('what a button did', () => {
    it('"Check now" says how many it checked, and what changed', () => {
        expect(roundText({ checked: Array.from({ length: 5 }, () => c('listed')) }, twelve)).toBe('Checked 5 of your 12 replies. Nothing new.')
        expect(roundText({ checked: [c('listed'), c('missing', { wasHidden: true }), c('listed')] }, known({ tracked: list(['listed', 3]) }))).toBe('Checked all 3 of your replies. Nothing new.')
        expect(roundText({ checked: [c('listed'), c('listed')] }, known({ tracked: list(['listed', 2]) }))).toBe('Checked both of your replies. Nothing new.')
        // with just the one, what came of it
        const single = known({ tracked: list(['listed', 1]) })
        expect(roundText({ checked: [c('missing')] }, single)).toBe("Checked: it's hidden.")
        expect(roundText({ checked: [c('listed')] }, single)).toBe('Checked: others see it.')
        expect(roundText({ checked: [c('listed')], skipped: 'read_budget' }, single)).toMatch(/^Checked: others see it\. Twisitter reached its own limit/)
        expect(roundText({ checked: [c('missing'), c('listed', { wasHidden: true }), c('listed', { wasHidden: true }), c('unknown')] }, twelve)).toBe("Checked 3 of your 12 replies. 1 more is hidden. 2 aren't hidden any more. 1 couldn't be checked.")
        expect(roundText({ checked: [c('unknown')] }, twelve)).toBe("Checked 1 reply, but couldn't tell whether it's hidden.")
    })

    it('"Check now" says why nothing ran, unless a notice at the top does', () => {
        const why = (skipped: string, s = twelve) => roundText({ skipped, checked: [] }, s)
        expect(why('read_budget')).toBe('Twisitter reached its own limit on reads from X. Checks go on by themselves in about 15 minutes.')
        expect(why('connecting')).toBe('A second account is signing in. Checks go on once that ends.')
        expect(why('second_account_changed')).toBe('The second account changed meanwhile. Check again.')
        expect(why('no_second_account')).toBe('Connect a second account first.')
        expect(why('a_new_reason')).toBe("The check didn't run. Try again.")
        // the notices: X's pause for the second account, and a sign-in X stopped taking
        for (const said of ['second_rate_limited', 'second_signed_out']) expect(why(said)).toBe('')
        expect(roundText({ checked: [] }, known())).toBe('No replies to check yet. Reply on x.com, or paste a link to a reply below.')
        expect(roundText({ checked: [] }, twelve)).toBe('The replies you watch can be checked once x.com is signed in as @author again.')
        // signed in, but in a pause X asked for
        const until = NOW + 12 * MINUTE
        const paused = known({ userStatus: { state: 'rate_limited', until }, tracked: list(['listed', 12]) })
        expect(roundText({ checked: [], tab: 'rate_limited' }, paused)).toBe(`The replies you watch can be checked once X's pause for your own account ends, at about ${clock(until)}.`)
        expect(oneText({ checked: [] }, paused)).toBe(`It can be checked once X's pause for your own account ends, at about ${clock(until)}.`)
        // some were checked before it stopped
        expect(roundText({ skipped: 'read_budget', checked: [c('listed')] }, twelve)).toMatch(/^Checked 1 of your 12 replies\. Nothing new\. Twisitter reached its own limit/)
    })

    it('"Check now" says when the newest replies couldn\'t be looked for, and why', () => {
        const until = NOW + 12 * MINUTE
        const paused = { userStatus: { state: 'rate_limited', until } }
        const empty = (tab: string, extra: Partial<Known> = {}) => roundText({ checked: [], tab }, known(extra))
        // with none watched, not that there are none
        expect(empty('error')).toBe("Twisitter couldn't look for your recent replies: x.com didn't answer, or not as it should. Check again in a few minutes.")
        // only a Replies tab teaches the new request (rounds.test.ts has the rest)
        expect(empty('stale_client')).toBe("Twisitter couldn't look for your recent replies: X changed its web app. Open the Replies tab of your own profile on x.com, then check again.")
        expect(empty('rate_limited', paused)).toBe(`Twisitter couldn't look for your recent replies: X asked for a pause with your own account. Check again at about ${clock(until)}.`)
        for (const state of ['signed_out', 'other_account']) expect(empty(state, { userStatus: { state } })).toBe("Twisitter couldn't look for your recent replies: that needs x.com signed in as @author.")
        // after what it did check
        const s = known({ ...paused, tracked: list(['listed', 12]) })
        expect(roundText({ checked: [c('listed'), c('listed')], tab: 'rate_limited' }, s)).toBe(`Checked 2 of your 12 replies. Nothing new. Twisitter couldn't look for newer ones: X asked for a pause with your own account. Check again at about ${clock(until)}.`)
        expect(roundText({ checked: [c('listed')], tab: 'error' }, known({ tracked: list(['listed', 1]) }))).toMatch(/^Checked: others see it\. Twisitter couldn't look for newer ones: /)
        // x.com signed in to the second account: its notice speaks of checks only
        const other = known({ userStatus: { state: 'other_account' }, tracked: list(['listed', 12]) })
        expect(roundText({ checked: [c('listed')], tab: 'other_account' }, other)).toBe("Checked 1 of your 12 replies. Nothing new. Twisitter couldn't look for newer ones: that needs x.com signed in as @author.")
        // X stopped taking the user's sign-in: its notice says why, by the answer
        const out = known({ userStatus: { state: 'signed_out' }, tracked: list(['listed', 12]) })
        expect(roundText({ checked: [c('listed')], tab: 'signed_out' }, out)).toBe('Checked 1 of your 12 replies. Nothing new.')
        // the second account's sign-in ended during it: its notice says so
        const gone = known({ secondStatus: { state: 'signed_out' }, tracked: list(['listed', 12]) })
        expect(roundText({ checked: [c('listed'), c('unknown', { stop: 'signed_out' })], tab: 'error' }, gone)).toBe("Checked 1 of your 12 replies. Nothing new. 1 couldn't be checked.")
        // offline, nothing answers: said once
        const offline = roundText({ checked: [c('unknown', { stop: 'error' }), c('unknown', { stop: 'error' })], tab: 'error' }, twelve)
        expect(offline).toBe("x.com didn't answer, or not as it should. Twisitter tries again by itself.")
        // what kept it from checking comes before it
        expect(roundText({ checked: [], skipped: 'read_budget', tab: 'error' }, twelve)).toMatch(/^Twisitter reached its own limit/)
    })

    it('every reason a round gives has its own words', () => {
        const source = fs.readFileSync(new URL('../../src/src/monitor.ts', import.meta.url), 'utf8')
        const reasons = new Set([...source.matchAll(/skipped(?:: | = )(?:.*\? )?'([a-z_]+)'/g)].map(m => m[1]))
        expect(reasons.size).toBeGreaterThan(3)
        for (const r of reasons) expect([r, roundText({ skipped: r, checked: [] }, twelve)]).not.toEqual([r, "The check didn't run. Try again."])
    })

    it('"Check again" and an added link say what came of the one', () => {
        expect(oneText({ checked: [c('missing', { wasHidden: true })] }, twelve)).toBe('Checked: still hidden.')
        expect(oneText({ checked: [c('missing')] }, twelve)).toBe("Checked: it's hidden.")
        expect(oneText({ checked: [c('listed', { wasHidden: true })] }, twelve)).toBe('Checked: others see it again.')
        expect(oneText({ checked: [c('listed')] }, twelve)).toBe('Checked: others see it.')
        expect(oneText({ checked: [c('deleted')] }, twelve)).toBe("Checked: it's deleted.")
        expect(oneText({ checked: [c('missing', { hidden: undefined })] }, twelve)).toBe('Checked: it shows the same to its author.')
        expect(oneText({ checked: [c('unknown')] }, twelve)).toBe("Checked, but couldn't tell this time.")
        expect(oneText({ checked: [] }, twelve)).toBe('It can be checked once x.com is signed in as @author again.')

        expect(linkText({ report: { checked: [c('missing')] } }, twelve)).toBe("Added. It's hidden.")
        expect(linkText({ report: { checked: [c('listed')] } }, twelve)).toBe('Added. Others see it.')
        expect(linkText({ already: true, report: { checked: [c('missing', { wasHidden: true })] } }, twelve)).toBe("You're watching that one already. Still hidden.")
        expect(linkText({ report: { checked: [], skipped: 'read_budget' } }, twelve)).toBe("Added. It's checked in about 15 minutes, once Twisitter's own limit on reads allows.")
        expect(linkText({ report: { checked: [], skipped: 'second_signed_out' } }, twelve)).toBe("Added. It's checked once @viewer is connected again.")
    })
})

describe('when a pause ends', () => {
    // the time X gave, never one before it
    it('is the time X gave, on to the next whole minute', () => {
        const until = NOW + 7 * MINUTE + 1000
        expect(clock(until)).toBe(clock(NOW + 8 * MINUTE))
        expect(clock(NOW)).toBe(new Date(NOW).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
        const paused = known({ secondStatus: { state: 'rate_limited', until }, userStatus: { state: 'rate_limited', until }, tracked: list(['listed', 3]) })
        expect(pauseText(until)).toBe(`X asked for a pause. Checks go on at about ${clock(until)}, by themselves.`)
        expect(problemText('rate_limited', 'link', paused)).toBe(`X asked for a pause. Try the link again at about ${clock(until)}.`)
        expect(problemText('user_trouble', 'account', paused)).toBe(`X isn't taking reads with your account right now. Try again at about ${clock(until)}.`)
        expect(accountStopText('rate_limited', 'user', paused)).toBe(`X asked for a pause. Check again at about ${clock(until)} to go on.`)
        expect(linkText({ report: { checked: [], skipped: 'second_rate_limited' } }, paused)).toBe(`Added. It's checked once X's pause ends, at about ${clock(until)}.`)
        // X gave no time
        expect(pauseText()).toBe('X asked for a pause. Checks go on in about 15 minutes, by themselves.')
    })

    it("names the user's own account's pause, which no notice at the top does", () => {
        const until = NOW + 5 * MINUTE
        const s = known({ userStatus: { state: 'rate_limited', until }, tracked: list(['listed', 1]) })
        expect(roundText({ checked: [{ id: '1', state: 'unknown', stop: 'rate_limited' }] }, s)).toBe(`X asked for a pause with your own account. Checks that need its view go on at about ${clock(until)}.`)
    })
})

describe('what went wrong', () => {
    // every code the background can answer a button with, or end a sign-in with
    const sourceOf = (file: string) => fs.readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8')
    const codesIn = (file: string) => new Set([...sourceOf(file).matchAll(/(?:(?:error|refuse): |cancelConnect\()'([a-z_]+)'/g)].map(m => m[1]))
    const s = known({ secondStatus: { state: 'signed_out' }, userStatus: { state: 'other_account', detail: '@viewer' } })

    it('has words for each code a sign-in, a link or an account check gives', () => {
        // the popup asks "Load it anyway" for this one itself
        const signIn = [...codesIn('src/connect.ts'), ...codesIn('src/setup.ts'), ...codesIn('background.ts')].filter(c => c !== 'no_session_yet')
        const link = [...codesIn('src/monitor.ts'), 'signed_out', 'stale_client', 'rate_limited', 'x_error', 'no_answer']
        const account = [...codesIn('src/account-check.ts'), 'user_trouble', 'second_trouble']
        for (const code of ['timed_out', 'not_signed_in', 'cancelled']) expect(signIn).toContain(code)
        expect(account).toContain('needs_second')
        for (const [about, codes] of [['sign-in', signIn], ['link', link], ['account', account]] as const)
            for (const code of codes) {
                const words = problemText(code, about, s)
                expect([code, words]).not.toEqual([code, expect.stringMatching(/That didn't work/)])
                // no codes, and none of the typed marks the rest of the popup leaves out
                expect(words).not.toMatch(/[a-z]_[a-z]|[’“”—]/)
            }
    })

    it('has words for each reason an account check stops', () => {
        const reasons = [...(/export type RunStop =([^]*?)\n\n/.exec(sourceOf('src/account-check.ts'))?.[1] || '').matchAll(/'([a-z_]+)'/g)].map(m => m[1])
        expect(reasons).toContain('failing')
        for (const stop of reasons) for (const reader of ['user', 'second']) expect([stop, accountStopText(stop, reader, s)]).toEqual([stop, expect.stringMatching(/^(x\.com |[A-Z])[^_’“”—]+\.$/)])
    })

    // Twisitter learns each request from the page that makes it (inject.ts,
    // learnOp): a post's page, its hidden replies, a Replies tab
    it('after X changes its web app, sends the user to a page for each request that was refused', () => {
        const stale = { checked: [c('unknown', { stop: 'stale_client' })] }
        // what a check reads: the post's list, its hidden replies, the reply's own page
        for (const words of [roundText(stale, twelve), oneText(stale, twelve), inShort(reply(checked('unknown', { stop: 'stale_client' })), true), accountStopText('stale_client', 'user', s)]) {
            expect(words).toMatch(/^X changed its web app\./)
            expect(words).toMatch(/open any post on x\.com/i)
            expect(words).toMatch(/"View hidden replies"/)
        }
        // the archive's check, on a post's page X has just loaded
        expect(stopText('stale_client')).toMatch(/Reload this page, open "View hidden replies"/)
        // a link reads the reply's own page alone, and "Check now" the user's Replies tab
        expect(problemText('stale_client', 'link', s)).toMatch(/Open any post on x\.com, then try again\.$/)
        expect(roundText({ checked: [], tab: 'stale_client' }, known())).toMatch(/Open the Replies tab of your own profile/)
    })

    it('names the account that has to be back', () => {
        expect(problemText('user_trouble', 'account', s)).toBe('x.com in this browser is signed in as @viewer now. Switch back to @author there, then try again.')
        expect(problemText('second_trouble', 'account', s)).toBe("X no longer accepts @viewer's sign-in. Connect it again, then try again.")
        expect(problemText(undefined, 'sign-in', s)).toBe("That didn't work (no answer). If it keeps happening, report a problem.")
    })
})
