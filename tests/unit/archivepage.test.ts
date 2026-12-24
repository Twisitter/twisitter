// The personal archive in an x.com tab (archive-page.ts) on a stand-in page:
// what the note says of the posts read there before that X's page hasn't
// shown. The rule: it says they aren't in the list only once X's page has read
// a list to its end; until then they just haven't loaded.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { countText, type NoteView } from '../../src/src/archive-note'
import { startArchive, type ArchivePage } from '../../src/src/archive-page'
import { detailAnswer, threadEntry, tweetEntry, xTweet } from './helpers'

// what the note was told to show, in turn; null: taken off the page
const shown: Array<NoteView | null> = []
vi.mock('../../src/src/archive-note', async original => ({
    ...(await original<typeof import('../../src/src/archive-note')>()),
    ArchiveNote: class {
        show(view: NoteView) {
            shown.push(view)
        }
        place() {}
        remove() {
            shown.push(null)
        }
    },
}))

const POST = '100'
const address = (post: string) => `https://x.com/writer/status/${post}`
// the replies read here on an earlier visit
const READ = ['901', '902', '903']
const NOT_LOADED = "3 posts you read here haven't loaded yet."
const NOT_LISTED = "3 posts you read here aren't in the list now."

const cursorEntry = (value: string, type = 'Bottom') => ({
    entryId: `cursor-${type.toLowerCase()}-${value}`,
    content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTimelineCursor', value, cursorType: type } },
})
const replies = (...ids: string[]) => ids.map(id => threadEntry(xTweet(id, { replyTo: POST })))
// X's first page of the post, and a later one: the replies each holds, and the
// cursor it leaves
const first = (next: string, ...ids: string[]) => detailAnswer(tweetEntry(xTweet(POST)), ...replies(...ids), cursorEntry(next))
const later = (next: string, ...ids: string[]) => detailAnswer(...replies(...ids), cursorEntry(next))
// a reply X shows a notice for, in its place
const notice = (id: string) => ({
    entryId: `conversationthread-${id}`,
    content: {
        entryType: 'TimelineTimelineModule',
        items: [
            {
                entryId: `conversationthread-${id}-tweet-${id}`,
                item: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: { __typename: 'TweetTombstone', tombstone: { text: { text: 'This Post is from an account that no longer exists.' } } } } } },
            },
        ],
    },
})

let page: ArchivePage
let href = ''
// how the background answers a count, from the ids the page says it showed
let counted: (showing: string[]) => Promise<{ ok: boolean; count: number; replies: number }>
const missing = (showing: string[]) => {
    const n = READ.filter(id => !showing.includes(id)).length
    return { ok: true, count: n, replies: n }
}

beforeEach(async () => {
    vi.useFakeTimers()
    shown.length = 0
    href = address(POST)
    counted = async showing => missing(showing)
    vi.stubGlobal('location', {
        get href() {
            return href
        },
    })
    vi.stubGlobal('document', { readyState: 'complete', body: {}, documentElement: {}, visibilityState: 'visible', querySelectorAll: () => [], addEventListener: () => {} })
    vi.stubGlobal('MutationObserver', class {
        observe() {}
    })
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 16))
    vi.stubGlobal('addEventListener', () => {})
    page = startArchive(
        async msg => (msg.action === 'archive-state' ? { on: true } : msg.action === 'archive-count' ? counted(msg.showing as string[]) : { ok: true }),
        () => '200000001',
    )
    await vi.advanceTimersByTimeAsync(50)
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

const says = () => {
    const view = shown[shown.length - 1]
    return view?.kind === 'count' ? countText(view) : view ? view.kind : ''
}
const answer = (json: unknown, cursor?: string) => page.onAnswer({ focalTweetId: POST, text: JSON.stringify(json), ...(cursor ? { cursor } : {}) })
// X answers the page (with the cursor it was asked with), and the note counts
const load = async (json: unknown, cursor?: string) => {
    answer(json, cursor)
    await vi.advanceTimersByTimeAsync(1500)
    return says()
}

describe('what the note says of replies X’s page hasn’t shown', () => {
    it('while X has more to load, that they haven’t loaded; at the list’s end, that they aren’t in it', async () => {
        expect(await load(first('c1', '1', '2'))).toBe(NOT_LOADED)
        expect(await load(later('c2', '3', '4'), 'c1')).toBe(NOT_LOADED)
        // X's last page leaves a cursor too, and adds nothing
        expect(await load(later('c3'), 'c2')).toBe(NOT_LISTED)
    })

    it('nothing once they all load', async () => {
        await load(first('c1', '1', '2'))
        expect(await load(later('c2', '901', '902'), 'c1')).toBe("1 post you read here hasn't loaded yet.")
        expect(await load(later('c3', '903'), 'c2')).toBe('')
    })

    it('another order is a list of its own: its pages may hold only replies loaded before', async () => {
        await load(first('c1', '1', '2', '3'))
        await load(later('c2', '4', '5', '6'), 'c1')
        expect(await load(first('r1', '7', '1', '2'))).toBe(NOT_LOADED)
        expect(await load(later('r2', '4', '5'), 'r1')).toBe(NOT_LOADED)
        expect(await load(later('r3', '3', '6'), 'r2')).toBe(NOT_LOADED)
        expect(await load(later('r4'), 'r3')).toBe(NOT_LISTED)
    })

    it('so is the same order, loaded again', async () => {
        await load(first('c1', '1', '2'))
        await load(later('c2', '3', '4'), 'c1')
        expect(await load(first('d1', '1', '2'))).toBe(NOT_LOADED)
        expect(await load(later('d2', '3', '4'), 'd1')).toBe(NOT_LOADED)
        expect(await load(later('d3'), 'd2')).toBe(NOT_LISTED)
    })

    it('back in an order X’s page kept, that list goes on where it was', async () => {
        await load(first('c1', '1', '2'))
        await load(first('r1', '2', '1'))
        expect(await load(later('c2', '3'), 'c1')).toBe(NOT_LOADED)
        expect(await load(later('c3'), 'c2')).toBe(NOT_LISTED)
    })

    it('a page that holds only X’s notices adds to the list', async () => {
        await load(first('c1', '1', '2'))
        expect(await load(detailAnswer(notice('3'), notice('4'), cursorEntry('c2')), 'c1')).toBe(NOT_LOADED)
        expect(await load(later('c3'), 'c2')).toBe(NOT_LISTED)
    })

    it('X’s errors, and the answers behind "Show probable spam" and "Show replies", don’t end it', async () => {
        await load(first('c1', '1', '2'))
        expect(await load({ errors: [{ code: 88, message: 'Rate limit exceeded' }] }, 'c1')).toBe(NOT_LOADED)
        expect(await load(detailAnswer(cursorEntry('s2')), 'behind-the-button')).toBe(NOT_LOADED)
        // then X's page asks again
        expect(await load(later('c2'), 'c1')).toBe(NOT_LISTED)
    })

    it('an answer in a shape X never sends is passed over', async () => {
        const odd = (entry: object) => ({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries', entries: [entry] }] } } })
        for (const entry of [{ entryId: 'conversationthread-1', content: { entryType: 'TimelineTimelineModule', items: {} } }, { entryId: 7, content: 'x' }, { content: { entryType: 'TimelineTimelineItem', itemContent: 5 } }]) expect(() => answer(odd(entry))).not.toThrow()
        expect(await load(first('c1', '1', '2'))).toBe(NOT_LOADED)
    })

    it('a post opened again after another page starts afresh', async () => {
        await load(first('c1', '1', '2'))
        expect(await load(later('c2'), 'c1')).toBe(NOT_LISTED)
        href = address('200')
        await vi.advanceTimersByTimeAsync(1100)
        href = address(POST)
        await vi.advanceTimersByTimeAsync(1100)
        expect(await load(first('d1', '1', '2'))).toBe(NOT_LOADED)
    })

    it('a count answered after X’s next page came speaks of the list it counted', async () => {
        let reply = () => {}
        counted = showing => new Promise(done => (reply = () => done(missing(showing))))
        await load(first('c1', '1', '2'))
        // the rest of the list, all three included, comes before the background's count
        answer(detailAnswer(...replies(...READ)), 'c1')
        reply()
        await vi.advanceTimersByTimeAsync(0)
        expect(says()).toBe(NOT_LOADED)
        counted = async showing => missing(showing)
        await vi.advanceTimersByTimeAsync(1500)
        expect(says()).toBe('')
    })
})
