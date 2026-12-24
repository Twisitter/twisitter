// The personal archive's pure parts: what a post page's answers hold
// (archive-copy.ts), the checks on what a page sends, and "Check them"
// (archive-check.ts) on the recorded answers and answers built like them.
import { describe, expect, it } from 'vitest'
import {
    cleanCopy,
    EARLIEST,
    heldBack,
    inChain,
    isNewer,
    MAX_NAME,
    MAX_TEXT,
    postResultsIn,
    readPost,
    readThreadAnswer,
    relationIn,
    statusIdFromUrl,
    type PageCopy,
    type PostRecord,
    type Role,
} from '../../src/src/archive-copy'
import { MAX_CANDIDATES, MAX_READS_PER_CLICK, pickCandidates, runArchiveCheck } from '../../src/src/archive-check'
import type { Copy } from '../../src/src/archive-store'
import { countText, othersText, resultsText, type ResultView } from '../../src/src/archive-note'
import { agoTwo } from '../../src/src/describe'
import { findInList } from '../../src/src/check'
import { DAY, MINUTE } from '../../src/src/store'
import { detailAnswer, fakeRead, fixture, hiddenAnswer, IDS, ok, threadEntry, tweetEntry, xTweet, type TweetOpts } from './helpers'

// A copy as the store keeps it, read on `post`'s page in `role`
const NOW = Date.UTC(2026, 11, 4, 12)
function copyOf(p: PostRecord, role: Role, post: string, lastSeen = NOW - DAY): Copy {
    return { ...p, keptAt: lastSeen, lastSeen, readerId: '200000009', pages: [{ post, role }], pageIds: [post], bytes: 100 }
}
const record = (r: any): PostRecord => {
    const p = readPost(r)
    if (!p) throw new Error('no record')
    return p
}

// ids for the built answers: a post (F) and the posts around it
const F = IDS.listedParent // 1000000000000000011, the recorded thread's post
const R1 = '1900000000000000006' // listed in listed_thread
const SPAM = '1000000000000000031' // behind "Show probable spam" in spam_section
const LATE = '1900000000000000050' // a reply the recordings don't hold
const LATE2 = '1900000000000000051'
const R2 = '1900000000000000052'
const ROOT = '1000000000000000001'

describe('what a post page answer holds (readThreadAnswer)', () => {
    it("takes the post, its direct replies and replies to replies from a recorded page", () => {
        const a = readThreadAnswer(fixture('listed_thread'), F)
        expect(a.focal).toBe('shown')
        expect(a.conversationId).toBe(F)
        expect(a.posts.map(p => [p.post.id, p.role])).toEqual([
            [F, 'post'],
            ['1900000000000000002', 'reply'],
            ['1900000000000000004', 'reply'],
            [R1, 'reply'],
            ['1900000000000000008', 'deeper'],
        ])
        expect(new Set(a.showing)).toEqual(new Set([F, '1900000000000000002', '1900000000000000004', R1, '1900000000000000008']))
        const reply = a.posts.find(p => p.post.id === R1)!.post
        expect(reply).toMatchObject({ inReplyTo: F, conversationId: F, screenName: 'user4', text: expect.any(String), createdAt: Date.UTC(2026, 0, 5, 12) })
    })

    it('marks the posts above a reply, and a deleted post as gone', () => {
        const a = readThreadAnswer(fixture('missing_reply_direct'), IDS.missingReply)
        expect(a.posts.map(p => [p.post.id, p.role])).toEqual([
            [IDS.missingParent, 'above'],
            [IDS.missingReply, 'post'],
        ])
        const gone = readThreadAnswer(fixture('deleted_direct'), IDS.deletedReply)
        expect(gone.focal).toBe('gone')
        expect(gone.posts).toEqual([])
        // a later page of replies doesn't hold the post
        expect(readThreadAnswer(fixture('missing_parent_bottom'), IDS.missingParent).focal).toBe('absent')
    })

    it('reads more of a reply thread (TimelineAddToModule) and quoted posts by where their quoter sat', () => {
        const quotedByPost = xTweet('1900000000000000060', { conv: '1900000000000000060' })
        const quotedByReply = xTweet('1900000000000000061', { conv: '1900000000000000061' })
        const post = xTweet(F, { extra: { quoted_status_result: { result: quotedByPost } }, legacy: { quoted_status_id_str: '1900000000000000060' } })
        const reply = xTweet(LATE, { replyTo: F, conv: F, extra: { quoted_status_result: { result: quotedByReply } } })
        const json = {
            data: {
                threaded_conversation_with_injections_v2: {
                    instructions: [
                        { type: 'TimelineAddEntries', entries: [tweetEntry(post), threadEntry(reply)] },
                        {
                            type: 'TimelineAddToModule',
                            moduleEntryId: `conversationthread-${LATE}`,
                            moduleItems: [{ entryId: 'x', item: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: xTweet(LATE2, { replyTo: LATE, conv: F }) } } } }],
                        },
                    ],
                },
            },
        }
        const a = readThreadAnswer(json, F)
        expect(a.posts.map(p => [p.post.id, p.role])).toEqual([
            [F, 'post'],
            ['1900000000000000060', 'quoted'],
            [LATE, 'reply'],
            ['1900000000000000061', 'quoted-reply'],
            [LATE2, 'deeper'],
        ])
        expect(a.posts[0].post.quotedId).toBe('1900000000000000060')
        expect(a.posts[0].post.quotedScreenName).toBe('writer')
    })

    it("says whether the list goes on: the cursor X's page asks for more with", () => {
        // X's first page and a later one that adds no post but holds a cursor
        expect(readThreadAnswer(fixture('listed_thread'), F).next).toBe('cursor-1')
        expect(readThreadAnswer(fixture('missing_parent_bottom'), IDS.missingParent)).toMatchObject({ next: 'cursor-2', showing: [] })
        // the end of a list with "Show probable spam" under it: that button's
        // cursor isn't the list's
        expect(readThreadAnswer(fixture('spam_parent_bottom'), IDS.missingParent)).not.toHaveProperty('next')
    })

    it("counts an edited post's earlier versions as showing", () => {
        const a = readThreadAnswer(detailAnswer(tweetEntry(xTweet(LATE2, { edits: [LATE, LATE2] }))), LATE2)
        expect(a.showing).toEqual(expect.arrayContaining([LATE, LATE2]))
        expect(a.posts[0].post.editIds).toEqual([LATE, LATE2])
    })
})

describe('what a copy keeps of a post (readPost)', () => {
    it('keeps the words X shows: long text, no leading mentions, no media link, links as they read', () => {
        const p = record(
            xTweet(LATE, {
                replyTo: F,
                text: '@one @two hello https://t.co/abc &amp; more https://t.co/pic',
                legacy: {
                    display_text_range: [9, 62],
                    entities: { urls: [{ url: 'https://t.co/abc', expanded_url: 'https://example.com/page' }] },
                    extended_entities: { media: [{ url: 'https://t.co/pic', type: 'photo' }, { url: 'https://t.co/pic', type: 'video' }] },
                    quote_count: 4,
                    bookmark_count: 5,
                },
                extra: { views: { count: '678', state: 'EnabledWithCount' } },
            }),
        )
        expect(p.text).toBe('hello https://example.com/page & more')
        expect(p.media).toEqual({ photos: 1, videos: 1, gifs: 0, poll: false })
        expect(p.counts).toEqual({ replies: 1, reposts: 2, quotes: 4, likes: 3, bookmarks: 5, views: 678 })
        const long = record(xTweet(LATE, { extra: { note_tweet: { note_tweet_results: { result: { text: 'the whole long post' } } } } }))
        expect(long.text).toBe('the whole long post')
    })

    it('keeps text that only looks like it starts with a mention', () => {
        expect(record(xTweet(LATE, { text: 'hi @one there', legacy: { display_text_range: [3, 13] } })).text).toBe('hi @one there')
    })

    it("notes a poll, but not whether the account is private or followed; refuses a record without what a copy needs", () => {
        const p = record(xTweet(LATE, { rel: { following: true }, userExtra: { privacy: { protected: true } }, extra: { card: { legacy: { name: 'poll2choice_text_only' } } } }))
        expect(p).toMatchObject({ media: { photos: 0, videos: 0, gifs: 0, poll: true } })
        expect(p).not.toHaveProperty('authorPrivate')
        expect(p).not.toHaveProperty('following')
        expect(readPost(xTweet(LATE, { handle: 'not a handle!' }))).toBeNull()
        expect(readPost(xTweet(LATE, { legacy: { created_at: 'never' } }))).toBeNull()
        expect(readPost({ __typename: 'TweetTombstone', tombstone: { text: { text: 'This Post was deleted' } } })).toBeNull()
        // X's visibility wrapper is opened
        expect(readPost({ __typename: 'TweetWithVisibilityResults', tweet: xTweet(LATE) })?.id).toBe(LATE)
    })

    it("reads the reader's relation to the author, a block by the author included", () => {
        const answer = detailAnswer(tweetEntry(xTweet(LATE, { rel: { muting: true, blocked_by: true } })), tweetEntry(xTweet(LATE2)))
        const all = postResultsIn(answer)
        expect([...all.keys()]).toEqual([LATE, LATE2])
        expect(relationIn(all.get(LATE))).toEqual({ muting: true, blockedBy: true })
        expect(relationIn(all.get(LATE2))).toEqual({})
    })

    it('sees X mark a post, or its account, as withheld in some countries', () => {
        expect(heldBack(xTweet(LATE))).toBe(false)
        expect(heldBack(xTweet(LATE, { legacy: { withheld_in_countries: [] } }))).toBe(false)
        expect(heldBack(xTweet(LATE, { legacy: { withheld_in_countries: ['DE'] } }))).toBe(true)
        expect(heldBack(xTweet(LATE, { legacy: { withheld_scope: 'status' } }))).toBe(true)
        const account = xTweet(LATE, { userExtra: { legacy: { withheld_in_countries: ['IN'] } } })
        expect(heldBack({ __typename: 'TweetWithVisibilityResults', tweet: account })).toBe(true)
    })
})

describe('what the background takes from a page', () => {
    const good = (o: Partial<PageCopy> = {}): any => ({ ...record(xTweet(LATE, { replyTo: F, conv: F })), role: 'reply', seen: NOW - MINUTE, ...o })

    it('keeps a well-formed copy, cutting long words to size and dropping fields it doesn’t know', () => {
        const c = cleanCopy({ ...good({ text: 'x'.repeat(MAX_TEXT + 5), name: 'n'.repeat(MAX_NAME + 5) }), extra: 'dropped', avatar: 'https://pbs.twimg.com/a.jpg', authorPrivate: true, following: true }, NOW)!
        expect(c.text.length).toBe(MAX_TEXT)
        expect(c.name.length).toBe(MAX_NAME)
        for (const k of ['extra', 'avatar', 'authorPrivate', 'following']) expect(c).not.toHaveProperty(k)
        // a time a little ahead is taken as now
        expect(cleanCopy(good({ seen: NOW + MINUTE }), NOW)!.seen).toBe(NOW)
        // a version named twice is kept once
        expect(cleanCopy(good({ editIds: [LATE2, LATE, LATE2] }), NOW)!.editIds).toEqual([LATE2, LATE])
    })

    it('refuses anything out of shape', () => {
        for (const bad of [
            { id: '12a' },
            { id: '1'.repeat(26) },
            { screenName: 'no spaces' },
            { role: 'sidebar' },
            { createdAt: EARLIEST - 1 },
            { seen: NOW + 2 * DAY },
            { inReplyTo: 'x' },
            { editIds: ['1900000000000000001'] },
            { counts: { likes: -1 } },
            { counts: { likes: 1.5 } },
            { media: { photos: 100, videos: 0, gifs: 0, poll: false } },
            { media: { photos: 1, videos: 0, gifs: 0 } },
            { text: 5 },
        ])
            expect(cleanCopy(good(bad as any), NOW), JSON.stringify(bad)).toBeNull()
        expect(cleanCopy(null, NOW)).toBeNull()
    })

    it('keeps only copies that sit in the post’s conversation where their role says', () => {
        const conv = F
        const at = (id: string, role: Role, o: Partial<PageCopy> = {}): PageCopy => ({ ...record(xTweet(id, { conv })), role, seen: NOW, ...o })
        const copies = [
            at(F, 'post'),
            at('1000000000000000005', 'above'),
            at(LATE, 'reply', { inReplyTo: F, quotedId: '1800000000000000001' }),
            at(LATE2, 'deeper', { inReplyTo: LATE }),
            // refused: above but newer than the post, a reply older than it, a
            // reply to another post, another conversation, the post's id under another role
            at('1900000000000000070', 'above'),
            at('1000000000000000004', 'reply', { inReplyTo: F }),
            at('1900000000000000071', 'reply', { inReplyTo: ROOT }),
            at('1900000000000000072', 'reply', { inReplyTo: F, conversationId: ROOT }),
            at('1000000000000000003', 'post'),
            // quoted: only beside a quoter in its place, in the same message
            at('1800000000000000001', 'quoted-reply', { conversationId: '1800000000000000001' }),
            at('1800000000000000002', 'quoted', { conversationId: '1800000000000000002' }),
        ]
        expect(inChain(copies, F, conv).map(c => c.id)).toEqual([F, '1000000000000000005', LATE, LATE2, '1800000000000000001'])
    })

    it("finds the post in a post page's address, and nothing in any other", () => {
        expect(statusIdFromUrl(`https://x.com/writer/status/${F}`)).toBe(F)
        expect(statusIdFromUrl(`https://x.com/i/web/status/${F}?s=20`)).toBe(F)
        expect(statusIdFromUrl(`https://x.com/writer/status/${F}/photo/1`)).toBe(F)
        expect(statusIdFromUrl(`https://x.com/writer/status/${F}/`)).toBe(F)
        for (const url of [
            `https://x.com/writer/status/${F}/likes`,
            `https://x.com/writer/status/${F}/quotes`,
            `https://evil.example/writer/status/${F}`,
            `http://x.com/writer/status/${F}`,
            'https://x.com/home',
            'https://x.com/writer/status/abc',
            undefined,
        ])
            expect(statusIdFromUrl(url), String(url)).toBeNull()
    })

    it('orders ids by age', () => {
        expect(isNewer('1900000000000000001', '1000000000000000001')).toBe(true)
        expect(isNewer('19000000000000000010', '1900000000000000001')).toBe(true)
        expect(isNewer(F, F)).toBe(false)
    })
})

describe('reading a reply list for several replies (findInList)', () => {
    it('stops once each reply turns up, and records every post the pages held', async () => {
        const viewer = fakeRead({ [`TweetDetail:${F}:`]: ok(fixture('listed_thread')) })
        const list = await findInList(viewer.read, F, [[R1]])
        expect(viewer.calls).toEqual([`TweetDetail:${F}:`])
        expect(list.seen.get(R1)).toEqual({ part: 'list', section: '' })
        expect(list.seen.get(F)).toBeTruthy()
        expect(list.truncated).toBe(false)
    })

    it('follows "Show probable spam" and names the part by its heading', async () => {
        const viewer = fakeRead({
            [`TweetDetail:${F}:`]: ok(fixture('spam_parent_page1')),
            [`TweetDetail:${F}:cursor-1`]: ok(fixture('spam_parent_bottom')),
            [`TweetDetail:${F}:cursor-3`]: ok(fixture('spam_section')),
        })
        const pages: any[] = []
        const list = await findInList(viewer.read, F, [[SPAM]], json => pages.push(json))
        expect(list.seen.get(SPAM)).toEqual({ part: 'fold', section: 'Probable spam' })
        expect(pages).toHaveLength(3)
    })

    it('finds a post by any of its versions, and reads to the end for one not there', async () => {
        const viewer = fakeRead({ [`TweetDetail:${F}:`]: ok(fixture('listed_thread')), [`TweetDetail:${F}:cursor-1`]: ok(fixture('missing_parent_bottom')) })
        const list = await findInList(viewer.read, F, [['1900000000000000001', R1], [LATE]])
        expect(viewer.calls).toEqual([`TweetDetail:${F}:`, `TweetDetail:${F}:cursor-1`])
        expect(list.seen.has(R1)).toBe(true)
        expect(list.seen.has(LATE)).toBe(false)
        expect(list.truncated).toBe(false)
    })

    it("has no list for a post that can't be seen", async () => {
        const viewer = fakeRead({ [`TweetDetail:${IDS.deletedReply}:`]: ok(fixture('deleted_direct')) })
        const list = await findInList(viewer.read, IDS.deletedReply, [[LATE]])
        expect(list.parent?.kind).not.toBe('tweet')
        expect(list.seen.size).toBe(0)
        expect(viewer.calls).toHaveLength(1)
    })
})

describe('"Check them" (runArchiveCheck)', () => {
    // F's list read to its end, without LATE: the recorded thread, then its
    // empty Bottom page
    const listToEnd = {
        [`TweetDetail:${F}:`]: ok(fixture('listed_thread')),
        [`TweetDetail:${F}:cursor-1`]: ok(fixture('missing_parent_bottom')),
    }
    const lateReply = (o: TweetOpts = {}) => xTweet(LATE, { replyTo: F, conv: F, ...o })
    const ownPage = (result: any) => ok(detailAnswer(tweetEntry(xTweet(F)), tweetEntry(result)))
    const replyCopy = (id = LATE) => copyOf(record(xTweet(id, { replyTo: F, conv: F })), 'reply', F)

    it('finds a reply further down the list without opening it', async () => {
        const viewer = fakeRead(listToEnd)
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [copyOf(record(xTweet(R1, { replyTo: F, conv: F })), 'reply', F)] })
        expect(run.results.map(r => r.finding)).toEqual(['listed'])
        expect(run.results[0].post).toBeUndefined()
        expect(viewer.calls).toEqual([`TweetDetail:${F}:`])
        expect(run.reads).toBe(1)
    })

    it('shows a reply behind "Show probable spam" in the words X serves now', async () => {
        const viewer = fakeRead({
            [`TweetDetail:${F}:`]: ok(fixture('spam_parent_page1')),
            [`TweetDetail:${F}:cursor-1`]: ok(fixture('spam_parent_bottom')),
            [`TweetDetail:${F}:cursor-3`]: ok(fixture('spam_section')),
        })
        const copy = copyOf({ ...record(xTweet(SPAM, { replyTo: F, conv: F })), text: 'the words when read' }, 'reply', F)
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [copy] })
        expect(run.results[0]).toMatchObject({ finding: 'fold', section: 'Probable spam', post: { id: SPAM, screenName: 'viewer' } })
        expect(run.results[0].post!.text).not.toBe('the words when read')
    })

    it("says a reply X serves on its own page but in no part of the list isn't in the list now", async () => {
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${LATE}:`]: ownPage(lateReply({ text: 'served now' })),
            [`ModeratedTimeline:${F}:`]: ok(fixture('hidden_empty')),
        })
        const run = await runArchiveCheck({ read: viewer.read, post: F, rootId: F, candidates: [replyCopy()] })
        expect(run.results[0]).toMatchObject({ finding: 'not_listed', post: { text: 'served now' } })
        // F is the first post: one hidden list
        expect(viewer.calls).toEqual([`TweetDetail:${F}:`, `TweetDetail:${F}:cursor-1`, `TweetDetail:${LATE}:`, `ModeratedTimeline:${F}:`])
    })

    it("says whose hidden list held a reply: the post's author's, or the first post's", async () => {
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${LATE}:`]: ownPage(lateReply()),
            [`TweetDetail:${LATE2}:`]: ownPage(xTweet(LATE2, { replyTo: F, conv: ROOT })),
            [`ModeratedTimeline:${F}:`]: ok(hiddenAnswer([lateReply()])),
            [`ModeratedTimeline:${ROOT}:`]: ok(hiddenAnswer([xTweet(LATE2, { replyTo: F, conv: ROOT })])),
        })
        const run = await runArchiveCheck({ read: viewer.read, post: F, rootId: ROOT, candidates: [replyCopy(), replyCopy(LATE2)] })
        expect(run.results.map(r => [r.id, r.finding])).toEqual([
            [LATE, 'hidden'],
            [LATE2, 'hidden_by_first'],
        ])
        expect(run.results[1].post?.id).toBe(LATE2)
    })

    it("doesn't blame X when the hidden replies may run on past the pages read, short pages too", async () => {
        // X's pages can come short of the list's end: a page that leaves a
        // cursor says there may be more, however few it held
        const some = (from: number, n: number) => Array.from({ length: n }, (_, i) => xTweet(String(1900000000000000100n + BigInt(from + i)), { replyTo: F, conv: F }))
        for (const size of [20, 2]) {
            const viewer = fakeRead({
                ...listToEnd,
                [`TweetDetail:${LATE}:`]: ownPage(lateReply()),
                [`ModeratedTimeline:${F}:`]: ok(hiddenAnswer(some(0, size), 'hidden-2')),
                [`ModeratedTimeline:${F}:hidden-2`]: ok(hiddenAnswer(some(size, size), 'hidden-3')),
            })
            const run = await runArchiveCheck({ read: viewer.read, post: F, rootId: F, candidates: [replyCopy()] })
            expect(run.results[0].finding, String(size)).toBe('unknown')
            expect(run.results[0].post).toBeUndefined()
            // it got to the reply, though it couldn't say
            expect(run.checked).toEqual([LATE])
            expect(viewer.calls).toContain(`ModeratedTimeline:${F}:hidden-2`)
            expect(viewer.calls).not.toContain(`ModeratedTimeline:${F}:hidden-3`)
        }
        // a page with no cursor ends the list: the reply is in no part of it
        const ended = fakeRead({
            ...listToEnd,
            [`TweetDetail:${LATE}:`]: ownPage(lateReply()),
            [`ModeratedTimeline:${F}:`]: ok(hiddenAnswer(some(0, 2))),
        })
        const run = await runArchiveCheck({ read: ended.read, post: F, rootId: F, candidates: [replyCopy()] })
        expect(run.results[0].finding).toBe('not_listed')
    })

    it('finds a reply on a hidden list under an older version than the one X serves now', async () => {
        // the copy is a first version; X serves its newest, and its author's
        // hidden list holds the first
        const first = '1900000000000000053'
        const newest = '1900000000000000054'
        const edited = (id: string) => xTweet(id, { replyTo: F, conv: F, edits: [first, newest] })
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${first}:`]: ownPage(edited(first)),
            [`TweetDetail:${newest}:`]: ownPage(edited(newest)),
            [`ModeratedTimeline:${F}:`]: ok(hiddenAnswer([edited(first)])),
        })
        const run = await runArchiveCheck({ read: viewer.read, post: F, rootId: F, candidates: [replyCopy(first)] })
        expect(run.results[0]).toMatchObject({ id: first, finding: 'hidden', post: { id: newest } })
    })

    it("drops the copy of a deleted reply and says only that it isn't on X", async () => {
        const viewer = fakeRead({ ...listToEnd, [`TweetDetail:${IDS.deletedReply}:`]: ok(fixture('deleted_direct')) })
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy(IDS.deletedReply)] })
        expect(run.results[0]).toMatchObject({ id: IDS.deletedReply, finding: 'gone' })
        expect(run.results[0].post).toBeUndefined()
        expect(run.drop).toEqual([IDS.deletedReply])
    })

    it('says a post is from an account X suspended, with no words, and keeps its copy', async () => {
        // the words would come from the copy, which the page sent
        const suspended = { __typename: 'TweetUnavailable', reason: 'Suspended' }
        const tombstone = { __typename: 'TweetTombstone', tombstone: { text: { text: 'This Post is from a suspended account. Learn more' } } }
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${LATE}:`]: ok(detailAnswer(tweetEntry(suspended, LATE))),
            [`TweetDetail:${LATE2}:`]: ok(detailAnswer(tweetEntry(tombstone, LATE2))),
            [`TweetDetail:${R2}:`]: ok(detailAnswer(tweetEntry(suspended, R2))),
        })
        const read = copyOf({ ...record(xTweet(LATE, { replyTo: F, conv: F })), text: 'the words when read' }, 'reply', F)
        const quoted = copyOf(record(xTweet(LATE2, { conv: F })), 'quoted', F)
        const followersOnly = copyOf(record(xTweet(R2, { replyTo: F, conv: F, userExtra: { privacy: { protected: true } } })), 'reply', F)
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [read, quoted, followersOnly] })
        expect(run.results.map(r => [r.id, r.finding])).toEqual([
            [LATE, 'suspended'],
            [LATE2, 'suspended'],
            [R2, 'suspended'],
        ])
        expect(run.results.every(r => !r.post)).toBe(true)
        expect(JSON.stringify(run)).not.toContain('the words when read')
        // copies stay: X didn't say deleted
        expect(run.drop).toEqual([])
    })

    it("keeps the copy of a post behind any other notice, a notice with no reason too, and shows none of it", async () => {
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${LATE}:`]: ok(detailAnswer(tweetEntry({ __typename: 'TweetUnavailable', reason: 'Unavailable' }, LATE))),
            [`TweetDetail:${LATE2}:`]: ok(detailAnswer(tweetEntry({ __typename: 'TweetUnavailable' }, LATE2))),
        })
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy(), replyCopy(LATE2)] })
        expect(run.results.map(r => r.finding)).toEqual(['gone', 'gone'])
        expect(run.results.every(r => !r.post)).toBe(true)
        expect(run.drop).toEqual([])
    })

    it("says nothing of a post whose record it can't read, and keeps its copy", async () => {
        // a record in a shape X hasn't sent before, bare and wrapped
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${LATE}:`]: ok(detailAnswer(tweetEntry({ __typename: 'TweetInSomeNewShape', words: 'new' }, LATE))),
            [`TweetDetail:${LATE2}:`]: ok(detailAnswer(tweetEntry({ __typename: 'TweetWithVisibilityResults', tweet: { __typename: 'TweetInSomeNewShape' } }, LATE2))),
        })
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy(), replyCopy(LATE2)] })
        expect(run.results.map(r => r.finding)).toEqual(['unknown', 'unknown'])
        expect(run.results[0].stop).toBe("the post's record couldn't be read")
        expect(run.drop).toEqual([])
        // two in a row: the rest wait, the second among them
        expect(run.stop).toBe('failing')
        expect(run.checked).toEqual([LATE])
    })

    it('shows no words of a post X marks as withheld, on its own page or behind a button', async () => {
        // behind "Show probable spam", marked withheld in some countries
        const section = fixture('spam_section')
        const mark = (o: any): void => {
            if (!o || typeof o !== 'object') return
            if (o.rest_id === SPAM && o.legacy) o.legacy.withheld_in_countries = ['DE']
            for (const v of Object.values(o)) mark(v)
        }
        mark(section)
        const viewer = fakeRead({
            [`TweetDetail:${F}:`]: ok(fixture('spam_parent_page1')),
            [`TweetDetail:${F}:cursor-1`]: ok(fixture('spam_parent_bottom')),
            [`TweetDetail:${F}:cursor-3`]: ok(section),
            [`TweetDetail:${LATE}:`]: ownPage(lateReply({ legacy: { withheld_in_countries: ['DE'] } })),
        })
        const folded = copyOf(record(xTweet(SPAM, { replyTo: F, conv: F })), 'reply', F)
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [folded, replyCopy()] })
        expect(run.results.map(r => [r.id, r.finding])).toEqual([
            [SPAM, 'withheld'],
            [LATE, 'withheld'],
        ])
        expect(run.results.every(r => !r.post)).toBe(true)
        expect(run.drop).toEqual([])
        expect(viewer.calls).not.toContain(`ModeratedTimeline:${F}:`)
    })

    it("says an author the user mutes or blocks, or who blocks the user, with no words", async () => {
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${LATE}:`]: ownPage(lateReply({ rel: { muting: true } })),
            [`TweetDetail:${LATE2}:`]: ownPage(xTweet(LATE2, { replyTo: F, conv: F, rel: { blocked_by: true } })),
            [`TweetDetail:${R1}:`]: ownPage(xTweet(R1, { replyTo: F, conv: F, rel: { blocking: true } })),
        })
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy(), replyCopy(LATE2)] })
        expect(run.results.map(r => r.finding)).toEqual(['muted', 'blocked_by'])
        expect(run.results.every(r => !r.post)).toBe(true)
        expect(viewer.calls).not.toContain(`ModeratedTimeline:${F}:`)
    })

    it("shows a reply to a post that can't be seen as there on its own page, never as dropped from a list", async () => {
        const gone = IDS.deletedReply
        const viewer = fakeRead({
            [`TweetDetail:${gone}:`]: ok(fixture('deleted_direct')),
            [`TweetDetail:${LATE}:`]: ownPage(xTweet(LATE, { replyTo: gone, conv: gone })),
        })
        const post = copyOf(record(xTweet(gone)), 'post', gone)
        const reply = copyOf(record(xTweet(LATE, { replyTo: gone, conv: gone })), 'reply', gone)
        const run = await runArchiveCheck({ read: viewer.read, post: gone, candidates: [post, reply] })
        expect(run.results.map(r => [r.id, r.finding])).toEqual([
            [gone, 'gone'],
            [LATE, 'shows'],
        ])
        // the post's own page is its list's first page: read once
        expect(viewer.calls).toEqual([`TweetDetail:${gone}:`, `TweetDetail:${LATE}:`])
        expect(run.drop).toEqual([gone])
    })

    it("checks a reply by X's answer, not the page's word: one X says replies elsewhere only shows", async () => {
        const viewer = fakeRead({ ...listToEnd, [`TweetDetail:${LATE}:`]: ownPage(lateReply({ replyTo: R1 })) })
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy()] })
        expect(run.results[0].finding).toBe('shows')
        expect(viewer.calls).not.toContain(`ModeratedTimeline:${F}:`)
    })

    it('opens a post above, and finds an edited reply by its newest version', async () => {
        const above = '1000000000000000005'
        // the copy is a first version, kept before its author edited it; X lists R1, the newest
        const first = '1900000000000000005'
        const viewer = fakeRead({
            ...listToEnd,
            [`TweetDetail:${above}:`]: ok(detailAnswer(tweetEntry(xTweet(above, { conv: above })))),
            [`TweetDetail:${first}:`]: ownPage(xTweet(first, { replyTo: F, conv: F, edits: [first, R1] })),
            [`TweetDetail:${R1}:`]: ownPage(xTweet(R1, { replyTo: F, conv: F, edits: [first, R1] })),
        })
        const candidates = [copyOf(record(xTweet(above, { conv: above })), 'above', F), replyCopy(first)]
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates })
        expect(run.results.map(r => [r.id, r.finding])).toEqual([
            [above, 'shows'],
            [first, 'listed'],
        ])
        expect(viewer.calls).toContain(`TweetDetail:${R1}:`)
    })

    it('stops on X’s refusal, and says nothing of what it didn’t check', async () => {
        const viewer = fakeRead({ [`TweetDetail:${F}:`]: { status: 429 } })
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy(), replyCopy(LATE2)] })
        expect(run.stop).toBe('rate_limited')
        expect(run.results.map(r => r.finding)).toEqual(['unknown', 'unknown'])
        expect(run.results.every(r => r.stop === 'rate_limited' && !r.post)).toBe(true)
        expect(run.checked).toEqual([])
        expect(viewer.calls).toHaveLength(1)
    })

    it('stops when its guard says so, and at its own limit of reads', async () => {
        const viewer = fakeRead({ ...listToEnd })
        let left = 1
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy()], guard: async () => (left-- > 0 ? null : 'connecting') })
        expect(run.stop).toBe('connecting')
        expect(run.reads).toBe(1)

        // each candidate opened costs a read: the limit holds
        const ids = Array.from({ length: MAX_CANDIDATES }, (_, i) => String(1900000000000000200n + BigInt(i)))
        const routes: Record<string, any> = { ...listToEnd, [`ModeratedTimeline:${F}:`]: ok(fixture('hidden_empty')) }
        for (const id of ids) routes[`TweetDetail:${id}:`] = ownPage(xTweet(id, { replyTo: F, conv: F, edits: [id, String(BigInt(id) + 1000n)] }))
        for (const id of ids) routes[`TweetDetail:${String(BigInt(id) + 1000n)}:`] = ownPage(xTweet(String(BigInt(id) + 1000n), { replyTo: F, conv: F }))
        const many = fakeRead(routes)
        const capped = await runArchiveCheck({ read: many.read, post: F, candidates: ids.map(id => replyCopy(id)) })
        expect(capped.reads).toBe(MAX_READS_PER_CLICK)
        expect(many.calls).toHaveLength(MAX_READS_PER_CLICK)
        // the click's own limit, not the account's
        expect(capped.stop).toBe('click_limit')
        expect(capped.results.filter(r => r.finding === 'unknown').length).toBeGreaterThan(0)
    })

    it("stops after X's answers fail twice in a row", async () => {
        const viewer = fakeRead({ ...listToEnd, [`TweetDetail:${LATE}:`]: { status: 500 }, [`TweetDetail:${LATE2}:`]: { status: 500 } })
        const run = await runArchiveCheck({ read: viewer.read, post: F, candidates: [replyCopy(), replyCopy(LATE2), replyCopy(R1)] })
        expect(run.stop).toBe('failing')
        expect(run.results.map(r => r.finding)).toEqual(['unknown', 'unknown', 'listed'])
        // the first failure's post counts as checked, not the second's, which stopped the click
        expect(new Set(run.checked)).toEqual(new Set([R1, LATE]))
    })

    it('picks the post and those above it first, then replies newest first, ten at most', () => {
        const c = (id: string, role: Role) => copyOf(record(xTweet(id, { conv: F })), role, F)
        const replies = Array.from({ length: 12 }, (_, i) => c(String(1900000000000000300n + BigInt(i)), 'reply'))
        const picked = pickCandidates([...replies, c('1000000000000000005', 'above'), c(F, 'post'), c('1800000000000000001', 'quoted')], F)
        expect(picked).toHaveLength(MAX_CANDIDATES)
        expect(picked.slice(0, 4).map(p => p.id)).toEqual([F, '1000000000000000005', '1800000000000000001', '1900000000000000311'])
        // the posts a check reached lately go last, so Check again gets to the rest
        const reached = new Set([F, '1000000000000000005', '1800000000000000001', ...replies.slice(5).map(r => r.id)])
        const again = pickCandidates([...replies, c('1000000000000000005', 'above'), c(F, 'post'), c('1800000000000000001', 'quoted')], F, reached)
        expect(again.slice(0, 5).map(p => p.id)).toEqual(['1900000000000000304', '1900000000000000303', '1900000000000000302', '1900000000000000301', '1900000000000000300'])
        expect(again.slice(5).map(p => p.id)).toEqual([F, '1000000000000000005', '1800000000000000001', '1900000000000000311', '1900000000000000310'])
    })
})

describe("the note's words", () => {
    it("never says a post is missing while X has more replies to load", () => {
        expect(countText({ count: 10, replies: 10, list: 'more' })).toBe("10 posts you read here haven't loaded yet.")
        expect(countText({ count: 1, replies: 1, list: 'more' })).toBe("1 post you read here hasn't loaded yet.")
        // the list has ended: they aren't in it
        expect(countText({ count: 3, replies: 3, list: 'ended' })).toBe("3 posts you read here aren't in the list now.")
        expect(countText({ count: 1, replies: 1, list: 'ended' })).toBe("1 post you read here isn't in the list now.")
        // the post itself, one above it or a quoted one is in no list, and
        // isn't waiting to load
        expect(countText({ count: 1, replies: 0, list: 'more' })).toBe("1 post you read here isn't showing now.")
        expect(countText({ count: 3, replies: 2, list: 'ended' })).toBe("3 posts you read here aren't showing now.")
        expect(countText({ count: 11, replies: 10, list: 'more' })).toBe("1 post you read here isn't showing now, and 10 more haven't loaded yet.")
        expect(countText({ count: 3, replies: 1, list: 'more' })).toBe("2 posts you read here aren't showing now, and 1 more hasn't loaded yet.")
        // the post is gone, and its list with it
        expect(countText({ count: 13, replies: 12, list: 'none' })).toBe("13 posts you read here aren't showing now.")
    })

    // a result as the background sends it: with a post when its words show
    const post = { name: 'A Writer', screenName: 'writer', text: 'words', counts: {}, createdAt: 0 }
    const withWords = new Set(['hidden', 'hidden_by_first', 'fold', 'not_listed', 'not_in_first_pages', 'shows'])
    const found = (...of: Array<[ResultView['finding'], number]>) => of.flatMap(([finding, n]) => Array.from({ length: n }, () => ({ finding, ...(withWords.has(finding) ? { post } : {}) })))

    it('says once, for all of them, what was hidden, and counts the rest', () => {
        const all = found(['listed', 7], ['suspended', 1], ['gone', 1], ['hidden', 1])
        expect(resultsText(all)).toBe('1 of the 10 posts you read here is hidden now.')
        expect(othersText(all)).toBe("1 is from an account X suspended. 1 isn't on X for you now. The other 7 are still in the list, further down.")
        expect(resultsText(found(['hidden', 1], ['fold', 1], ['hidden_by_first', 1], ['not_listed', 1]))).toBe("3 of the 4 posts you read here are hidden now, and 1 isn't in the list.")
        expect(othersText(found(['hidden', 1], ['listed', 1]))).toBe('The other one is still in the list, further down.')
        expect(resultsText(found(['hidden', 2]))).toBe('Both posts you read here are hidden now.')
        expect(resultsText(found(['fold', 1]))).toBe('The post you read here is hidden now.')
    })

    it('says so when none was found hidden, and what the posts shown under it are', () => {
        const none = found(['gone', 2], ['suspended', 1])
        expect(resultsText(none)).toBe('None of the 3 posts you read here was found hidden by the post\'s author or behind "Show probable spam".')
        expect(othersText(none)).toBe("1 is from an account X suspended. 2 aren't on X for you now.")
        expect(resultsText(found(['gone', 1], ['listed', 1]))).toMatch(/^Neither of the posts you read here was found hidden/)
        expect(resultsText(found(['not_listed', 2], ['listed', 3]))).toBe("2 of the 5 posts you read here aren't in the list now.")
        expect(resultsText(found(['shows', 1], ['gone', 1], ['listed', 5]))).toBe('1 of the 7 posts you read here shows on its own page.')
        // with posts left for the next click, it counts those checked
        expect(resultsText(found(['listed', 9], ['gone', 1]), 3)).toMatch(/^None of the 10 posts checked was found hidden/)
        expect(resultsText(found(['hidden', 1], ['listed', 9]), 3)).toBe('1 of the 10 posts checked is hidden now.')
    })

    it('says it once when they all came to the same, one post or several', () => {
        const lines: Array<[ResultView['finding'], string, string]> = [
            ['gone', "The post you read here isn't on X for you now.", 'None of the 3 posts you read here is on X for you now.'],
            ['unknown', "The post you read here couldn't be checked this time.", 'None of the 3 posts you read here could be checked this time.'],
            ['not_listed', "The post you read here isn't in the list now.", 'None of the 3 posts you read here is in the list now.'],
            ['not_in_first_pages', "The post you read here isn't in the first pages X lists.", 'None of the 3 posts you read here is in the first pages X lists.'],
            ['listed', 'The post you read here is still in the list, further down.', 'All 3 posts you read here are still in the list, further down.'],
            ['suspended', 'The post you read here is from an account X suspended.', 'All 3 posts you read here are from accounts X suspended.'],
            ['muted', 'The post you read here is from an account you mute.', 'All 3 posts you read here are from accounts you mute.'],
            ['blocked', 'The post you read here is from an account you block.', 'All 3 posts you read here are from accounts you block.'],
            ['blocked_by', 'The post you read here is from an account that blocks you.', 'All 3 posts you read here are from accounts that block you.'],
            ['withheld', "The post you read here is withheld in some countries, so it isn't shown here.", "All 3 posts you read here are withheld in some countries, so they aren't shown here."],
            ['shows', 'The post you read here shows on its own page.', 'All 3 posts you read here show on their own pages.'],
        ]
        for (const [finding, one, three] of lines) {
            expect(resultsText(found([finding, 1]))).toBe(one)
            expect(resultsText(found([finding, 3]))).toBe(three)
            expect(othersText(found([finding, 3]))).toBe('')
        }
    })
})

describe("the note's times", () => {
    it('says when in two units at most', () => {
        const now = NOW
        expect(agoTwo(now - 30 * 1000, now)).toBe('just now')
        expect(agoTwo(now + MINUTE, now)).toBe('just now')
        expect(agoTwo(now - MINUTE, now)).toBe('1 minute ago')
        expect(agoTwo(now - 2 * 60 * MINUTE, now)).toBe('2 hours ago')
        expect(agoTwo(now - 61 * MINUTE, now)).toBe('1 hour, 1 minute ago')
        expect(agoTwo(now - (3 * DAY + 5 * 60 * MINUTE), now)).toBe('3 days, 5 hours ago')
        expect(agoTwo(now - DAY, now)).toBe('1 day ago')
    })
})
