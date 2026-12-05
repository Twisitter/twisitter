// "Check them" on a Twisitter note (the personal archive): what X says now
// about the posts the user read on a post's page that the page no longer
// shows. Read as the user, only on the user's click, through the paced reader
// Twisitter's own checks use. Pure apart from the reads it's given.
//
// 1. For the replies, the post's reply list, the way walkThread reads it: in
//    it, or behind "Show probable spam" or a button like it. Most replies a
//    page doesn't show yet are only further down, and a few pages find them.
// 2. Each post not found there, on its own page: deleted or not there, an
//    account X suspended, an author the user mutes or blocks or who blocks
//    the user, or there. An edited post goes by its newest version.
// 3. For direct replies still there: the post's hidden-replies list, then
//    the conversation's first post's. A reply on neither is in no part of the
//    list. When the post itself can't be seen, its replies have no list.
//
// Text shown comes only from these reads, never from a copy: the page sent
// the copies, and anything in the page can be rewritten.

import type { Role, PostRecord } from './archive-copy'
import { heldBack, isNewer, postResultIn, postResultsIn, readPost, relationIn, type Relation } from './archive-copy'
import type { Copy } from './archive-store'
import { DELETED, findInList, type ListHit, type ListRead, type Read } from './check'
import { parseTimeline } from './timeline'
import { classifyAnswer, describeAnswer, moderatedVariables, tweetDetailVariables, type AnswerKind, type XAnswer } from './x-api'

// Posts one click checks, and the reads it may take
export const MAX_CANDIDATES = 10
export const MAX_READS_PER_CLICK = 20
// checks in a row X's answers failed, before the rest wait
const ERRORS_TO_STOP = 2
// <post>/hidden: pages read
const HIDDEN_PAGES = 2

export type Finding =
    // deleted, nothing where it was, private, withheld: no author or text
    | 'gone'
    | 'muted'
    | 'blocked'
    // its author blocks the user
    | 'blocked_by'
    // X marks it withheld in some countries: no words (heldBack)
    | 'withheld'
    // its author's account is suspended: no words, since they'd come from
    // the copy the page sent
    | 'suspended'
    // on the post's hidden-replies list
    | 'hidden'
    // on the hidden-replies list of the conversation's first post
    | 'hidden_by_first'
    // behind "Show probable spam" or a button like it
    | 'fold'
    // in no part of a reply list read to its end
    | 'not_listed'
    // not in the pages a check reads of a long list
    | 'not_in_first_pages'
    // still in the list, further down
    | 'listed'
    // there on its own page: a post above, the post, a quoted one, or a reply
    // to a post that can't be seen
    | 'shows'
    // the check didn't get to it, or couldn't say
    | 'unknown'

// The findings that show the post's words
export const WITH_TEXT: ReadonlySet<Finding> = new Set(['hidden', 'hidden_by_first', 'fold', 'not_listed', 'not_in_first_pages', 'shows'])

export interface ArchiveResult {
    id: string
    role: Role
    finding: Finding
    // when the user last read it on the page
    readAt: number
    // X's words for a closed part of the list
    section?: string
    // what shows: X's post as it answered now
    post?: PostRecord
    // why the check stopped before it
    stop?: string
}

export interface ArchiveCheckRun {
    results: ArchiveResult[]
    // copies to drop: X said deleted, or showed nothing where the post was
    drop: string[]
    // the posts the check got to, "unknown" ones included: not those a stop
    // left unread
    checked: string[]
    reads: number
    stop?: string
}

// A reason to read no more (a guard, X's refusal)
class Stopped extends Error {
    constructor(readonly why: string) {
        super(why)
    }
}
const FATAL: ReadonlySet<AnswerKind> = new Set(['rate_limited', 'signed_out', 'stale_client'])

type Opened =
    | { stop: Exclude<AnswerKind, 'ok'>; detail: string }
    | { gone: true; deleted: boolean; empty: boolean; suspended: boolean }
    | { withheld: true }
    | { post: PostRecord; relation: Relation }

// A post's own page, as the user sees it
async function openPost(read: Read, id: string): Promise<Opened> {
    const answer = await read('TweetDetail', tweetDetailVariables(id))
    const kind = classifyAnswer(answer)
    if (kind !== 'ok') return { stop: kind, detail: describeAnswer(answer) }
    const own = parseTimeline(answer.json).tweets.find(t => t.id === id)
    // X answers a post's page with an entry for it even when it's deleted or
    // kept from the reader: one without it is something else
    if (!own) return { stop: 'error', detail: "the answer didn't hold the post" }
    if (own.kind !== 'tweet') {
        // a record in a shape X hasn't sent before says nothing, and its copy
        // stays
        if (own.unreadable) return { stop: 'error', detail: "the post's record couldn't be read" }
        const note = own.note || ''
        return {
            gone: true,
            deleted: DELETED.test(note),
            // an entry with no record at all, no notice either: X's answer
            // for a deleted post
            empty: own.kind === 'unavailable' && own.note === undefined,
            suspended: own.kind === 'unavailable' ? /^suspended$/i.test(note) : /suspended account/i.test(note),
        }
    }
    const result = postResultIn(answer.json, id)
    if (heldBack(result)) return { withheld: true }
    const post = readPost(result)
    if (!post) return { stop: 'error', detail: "the post's record was cut short" }
    return { post, relation: relationIn(result) }
}

// <post>/hidden as the user sees it, two pages at most as check.ts reads it.
// `want` maps each version of a reply to the reply. `more`: a page with a
// cursor went unread, so the list may go on (X's pages can come short of
// its end).
async function hiddenOn(read: Read, root: string, want: ReadonlyMap<string, string>) {
    const found = new Set<string>()
    const replies = new Set(want.values())
    let cursor: string | undefined
    for (let i = 0; i < HIDDEN_PAGES; i++) {
        const answer = await read('ModeratedTimeline', moderatedVariables(root, cursor))
        const kind = classifyAnswer(answer)
        if (kind !== 'ok') {
            if (FATAL.has(kind)) throw new Stopped(kind)
            return { found, read: false, more: false }
        }
        const page = parseTimeline(answer.json)
        for (const t of page.tweets) {
            const reply = t.kind === 'tweet' ? want.get(t.id) : undefined
            if (reply) found.add(reply)
        }
        const next = page.cursors.find(c => c.type === 'Bottom')
        if (found.size >= replies.size || !page.tweets.length || !next) break
        if (i === HIDDEN_PAGES - 1) return { found, read: true, more: true }
        cursor = next.value
    }
    return { found, read: true, more: false }
}

const NOT_READ = { found: new Set<string>(), read: true, more: false }

const newestOf = (post: PostRecord): string => (post.editIds || []).reduce((a, b) => (isNewer(b, a) ? b : a), post.id)
const versionsOf = (c: Copy): string[] => [c.id, ...(c.editIds || []).filter(e => e !== c.id)]

export interface ArchiveCheckInput {
    read: Read
    // the page's post, and its conversation's first post
    post: string
    rootId?: string
    candidates: Copy[]
    // a reason to stop before the next read, if there is one
    guard?: () => Promise<string | null>
    progress?: (done: number, total: number) => void
}

export async function runArchiveCheck({ read: readAs, post, rootId, candidates, guard, progress }: ArchiveCheckInput): Promise<ArchiveCheckRun> {
    let reads = 0
    // each request once a click: the post's own page is its list's first page
    const answers = new Map<string, XAnswer>()
    const read: Read = async (name, variables) => {
        const key = `${name}:${JSON.stringify(variables)}`
        const had = answers.get(key)
        if (had) return had
        const why = (await guard?.()) || (reads >= MAX_READS_PER_CLICK ? 'click_limit' : null)
        if (why) throw new Stopped(why)
        reads++
        const answer = await readAs(name, variables)
        if (classifyAnswer(answer) === 'ok') answers.set(key, answer)
        return answer
    }
    const roleOf = (c: Copy): Role => c.pages.find(p => p.post === post)?.role || 'reply'
    const results = new Map<string, ArchiveResult>()
    const drop: string[] = []
    const finish = (c: Copy, finding: Finding, extra: Partial<ArchiveResult> = {}) => {
        results.set(c.id, { id: c.id, role: roleOf(c), finding, readAt: c.lastSeen, ...extra })
        progress?.(results.size, candidates.length)
    }
    let stop: string | undefined
    try {
        // 1. the reply list, for the replies (by any of their versions)
        const replies = candidates.filter(c => roleOf(c) === 'reply')
        // each post's record in the list's pages, for the words of a reply
        // found behind a button
        const records = new Map<string, any>()
        let list: ListRead | null = null
        if (replies.length) {
            list = await findInList(read, post, replies.map(versionsOf), json => {
                for (const [id, r] of postResultsIn(json)) if (!records.has(id)) records.set(id, r)
            })
            if (list.stop && FATAL.has(list.stop)) throw new Stopped(list.stop)
        }
        const inList = (ids: string[]): { id: string; hit: ListHit } | null => {
            for (const id of ids) {
                const hit = list?.seen.get(id)
                if (hit) return { id, hit }
            }
            return null
        }
        // A reply the list holds: listed, or behind a button with the words X
        // serves now (from the list's page, or else its own). False when
        // its words wait on its own page.
        const fromList = (c: Copy, found: { id: string; hit: ListHit }, own?: PostRecord): boolean => {
            if (found.hit.part === 'list') {
                finish(c, 'listed')
                return true
            }
            const raw = records.get(found.id)
            const rel = raw ? relationIn(raw) : {}
            const shown = (raw && readPost(raw)) || own
            if (rel.muting) finish(c, 'muted')
            else if (rel.blocking) finish(c, 'blocked')
            else if (rel.blockedBy) finish(c, 'blocked_by')
            else if (raw && heldBack(raw)) finish(c, 'withheld')
            else if (shown) finish(c, 'fold', { post: shown, section: found.hit.section })
            else return false
            return true
        }
        for (const c of replies) {
            const found = inList(versionsOf(c))
            if (found) fromList(c, found)
        }
        // the post itself can't be seen: its replies have no list to be in
        const postGone = !!list?.parent && list.parent.kind !== 'tweet'

        // 2. the rest, each on its own page
        const live: Array<{ copy: Copy; post: PostRecord }> = []
        let errors = 0
        for (const c of candidates) {
            if (results.has(c.id)) continue
            let opened = await openPost(read, c.id)
            // an edited post goes by its newest version
            if ('post' in opened && newestOf(opened.post) !== opened.post.id) opened = await openPost(read, newestOf(opened.post))
            if ('stop' in opened) {
                if (FATAL.has(opened.stop)) throw new Stopped(opened.stop)
                if (++errors >= ERRORS_TO_STOP) throw new Stopped('failing')
                finish(c, 'unknown', { stop: opened.detail })
                continue
            }
            errors = 0
            if ('withheld' in opened) {
                finish(c, 'withheld')
                continue
            }
            if ('gone' in opened) {
                // X suspended its account: said so, with no words, since they'd
                // come from the copy the page sent (the user's call, the
                // plan's D2)
                if (opened.suspended) finish(c, 'suspended')
                else {
                    // the copy goes only when X says deleted, or holds no record
                    if (opened.deleted || opened.empty) drop.push(c.id)
                    finish(c, 'gone')
                }
                continue
            }
            const rel = opened.relation
            if (rel.muting) finish(c, 'muted')
            else if (rel.blocking) finish(c, 'blocked')
            else if (rel.blockedBy) finish(c, 'blocked_by')
            else {
                const isReply = roleOf(c) === 'reply'
                // an edited reply the list holds by its newest version
                const found = isReply ? inList([opened.post.id]) : null
                if (found && fromList(c, found, opened.post)) continue
                // a direct reply by X's answer, not the page's word
                if (isReply && opened.post.inReplyTo === post && !postGone) live.push({ copy: c, post: opened.post })
                else finish(c, 'shows', { post: opened.post })
            }
        }

        // 3. the hidden-replies lists, as the user sees them
        if (live.length) {
            // each reply by any of its versions, the copy's and X's now
            const want = new Map<string, string>()
            for (const l of live) for (const v of [l.post.id, ...(l.post.editIds || []), ...versionsOf(l.copy)]) if (!want.has(v)) want.set(v, l.post.id)
            const byPost = await hiddenOn(read, post, want)
            const rest = new Map([...want].filter(([, id]) => !byPost.found.has(id)))
            const byFirst = rest.size && rootId && rootId !== post ? await hiddenOn(read, rootId, rest) : NOT_READ
            for (const l of live) {
                const id = l.post.id
                if (byPost.found.has(id)) finish(l.copy, 'hidden', { post: l.post })
                else if (byFirst.found.has(id)) finish(l.copy, 'hidden_by_first', { post: l.post })
                // a list or hidden page not read, or not to its end, says nothing
                else if (!list || list.stop) finish(l.copy, 'unknown', { stop: list?.stopDetail || "the reply list couldn't be read" })
                else if (!byPost.read || !byFirst.read || byPost.more || byFirst.more) finish(l.copy, 'unknown', { stop: "the hidden replies couldn't be read to their end" })
                else finish(l.copy, list.truncated ? 'not_in_first_pages' : 'not_listed', { post: l.post })
            }
        }
    } catch (e) {
        if (!(e instanceof Stopped)) throw e
        stop = e.why
    }
    const checked = [...results.keys()]
    for (const c of candidates) if (!results.has(c.id)) results.set(c.id, { id: c.id, role: roleOf(c), finding: 'unknown', readAt: c.lastSeen, ...(stop ? { stop } : {}) })
    return { results: candidates.map(c => results.get(c.id)!), drop, checked, reads, ...(stop ? { stop } : {}) }
}

// The posts a click checks, at most MAX_CANDIDATES: those a check here hasn't
// reached lately first (`checked`), so Check again gets to the rest; then
// the post itself, the posts above it and those quoted in them, then
// replies, newest first
export function pickCandidates(copies: Copy[], post: string, checked: ReadonlySet<string> = new Set()): Copy[] {
    const rank: Record<Role, number> = { post: 0, above: 1, quoted: 2, reply: 3, deeper: 4, 'quoted-reply': 5 }
    const roleOf = (c: Copy): Role => c.pages.find(p => p.post === post)?.role || 'reply'
    return [...copies]
        .sort((a, b) => Number(checked.has(a.id)) - Number(checked.has(b.id)) || rank[roleOf(a)] - rank[roleOf(b)] || (isNewer(a.id, b.id) ? -1 : isNewer(b.id, a.id) ? 1 : 0))
        .slice(0, MAX_CANDIDATES)
}
