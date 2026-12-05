// The personal archive's posts: what a copy of a post holds, read from X's
// own answers, and the checks on what a page sends. Pure, so the tests run it
// on recorded answers.
//
// A copy keeps a post the user read on a post's page (x.com/<user>/status/<id>):
// that post, the posts above it, the replies under it and the posts quoted in
// them. Never media, media addresses or profile pictures: media goes in as
// words (counts of photos, videos and GIFs, and whether there's a poll).

import { createdAtMs, findInstructions, readTweetResult, relationOf, type ReaderRelation } from './timeline'
import { isTweetId } from './x-api'

// Where a post sat on the page it was read on
//   post: the page's own post; above: a post above it; reply: a direct reply;
//   deeper: a reply to a reply; quoted: quoted in the post or one above it;
//   quoted-reply: quoted in a reply
export type Role = 'post' | 'above' | 'reply' | 'deeper' | 'quoted' | 'quoted-reply'
export const ROLES: ReadonlySet<Role> = new Set(['post', 'above', 'reply', 'deeper', 'quoted', 'quoted-reply'])
// The posts a note counts: replies to replies aren't, since X shows only part
// of each reply's own replies under the post, nor posts quoted in replies
export const COUNTED_ROLES: ReadonlySet<Role> = new Set(['post', 'above', 'reply', 'quoted'])

export interface Media {
    photos: number
    videos: number
    gifs: number
    poll: boolean
}

export interface Counts {
    replies?: number
    reposts?: number
    quotes?: number
    likes?: number
    bookmarks?: number
    views?: number
}

// A post as X's answer gave it
export interface PostRecord {
    id: string
    conversationId: string
    inReplyTo?: string
    quotedId?: string
    // the handle of the post it quotes, when X sent that post
    quotedScreenName?: string
    // every version's id, this one's included, when it was edited
    editIds?: string[]
    authorId: string
    screenName: string
    name: string
    // X marked the account private when it was read
    authorPrivate?: boolean
    // the reading account follows the author
    following?: boolean
    text: string
    media?: Media
    counts: Counts
    createdAt: number
}

// What a page sends to keep: the post, where it sat, and when it was on screen
export interface PageCopy extends PostRecord {
    role: Role
    seen: number
}

export const MAX_TEXT = 30000
export const MAX_NAME = 100
export const MAX_EDITS = 10
// X's first posts are from 2006
export const EARLIEST = Date.UTC(2006, 0, 1)
const DAY = 24 * 60 * 60 * 1000

// Snowflake ids grow with time: a longer id, or a larger one as long, is newer
export const isNewer = (a: string, b: string): boolean => a.length > b.length || (a.length === b.length && a > b)

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const whole = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e13 ? v : undefined)

// The text X shows: a long post's full text, links as they read, without the
// media link X shows as the media and the leading mentions X leaves out of a
// reply's text
function textOf(r: any, legacy: any): string {
    const note = r?.note_tweet?.note_tweet_results?.result
    const long = typeof note?.text === 'string' && note.text ? note.text : ''
    let text = long || String(legacy?.full_text || '')
    if (!long) {
        const start = Array.isArray(legacy?.display_text_range) ? Number(legacy.display_text_range[0]) : 0
        if (Number.isInteger(start) && start > 0) {
            const chars = Array.from(text)
            // only mentions and spaces: anything else means the range isn't what it seems
            if (/^(\s*@\w{1,15})+\s*$/.test(chars.slice(0, start).join(''))) text = chars.slice(start).join('')
        }
        for (const m of [...(legacy?.extended_entities?.media || []), ...(legacy?.entities?.media || [])])
            if (typeof m?.url === 'string' && m.url) text = text.split(m.url).join('')
    }
    const urls = long ? note?.entity_set?.urls : legacy?.entities?.urls
    for (const u of Array.isArray(urls) ? urls : [])
        if (typeof u?.url === 'string' && u.url && typeof u.expanded_url === 'string') text = text.split(u.url).join(u.expanded_url)
    return decode(text).trim().slice(0, MAX_TEXT)
}

function mediaOf(r: any, legacy: any): Media | undefined {
    const list = legacy?.extended_entities?.media || legacy?.entities?.media || []
    const media: Media = { photos: 0, videos: 0, gifs: 0, poll: /^poll\d/.test(String(r?.card?.legacy?.name || '')) }
    for (const m of Array.isArray(list) ? list : []) {
        if (m?.type === 'photo') media.photos++
        else if (m?.type === 'video') media.videos++
        else if (m?.type === 'animated_gif') media.gifs++
    }
    return media.photos || media.videos || media.gifs || media.poll ? media : undefined
}

const editIdsOf = (r: any): string[] | undefined => {
    const ec = r?.edit_control
    const ids = ec?.edit_tweet_ids || ec?.edit_control_initial?.edit_tweet_ids
    const out = Array.isArray(ids) ? ids.filter(isTweetId).slice(0, MAX_EDITS) : []
    return out.length > 1 ? out : undefined
}

// Unwraps X's visibility wrapper, as readTweetResult does
const unwrap = (r: any): any => (r?.__typename === 'TweetWithVisibilityResults' ? r.tweet : r)

// A post X sent, or null for none (a deleted post's stand-in, a post X won't
// show, a record without what a copy needs)
export function readPost(result: any): PostRecord | null {
    const r = unwrap(result)
    const t = readTweetResult(r)
    if (!t || t.kind !== 'tweet' || !isTweetId(t.id)) return null
    const legacy = r.legacy || {}
    const user = r.core?.user_results?.result || {}
    const createdAt = createdAtMs(t.createdAt)
    const conversationId = t.conversationId || ''
    if (!isTweetId(t.authorId) || !t.screenName || !/^[A-Za-z0-9_]{1,15}$/.test(t.screenName) || createdAt === undefined || !isTweetId(conversationId)) return null
    const quoted = unwrap(r.quoted_status_result?.result)
    const quotedPost = quoted ? readTweetResult(quoted) : null
    const quotedId = [legacy.quoted_status_id_str, quotedPost?.kind === 'tweet' ? quotedPost.id : undefined].find(isTweetId)
    const quotedScreenName = quotedPost?.kind === 'tweet' && quotedPost.screenName && /^[A-Za-z0-9_]{1,15}$/.test(quotedPost.screenName) ? quotedPost.screenName : undefined
    const relation: ReaderRelation = relationOf(user) || {}
    const isPrivate = [user.privacy?.protected, user.legacy?.protected].find(v => typeof v === 'boolean')
    const name = String(user.core?.name || user.legacy?.name || '').slice(0, MAX_NAME)
    const views = Number(r.views?.count)
    const counts: Counts = {}
    const put = (k: keyof Counts, v: unknown) => {
        const n = whole(v)
        if (n !== undefined) counts[k] = n
    }
    put('replies', legacy.reply_count)
    put('reposts', legacy.retweet_count)
    put('quotes', legacy.quote_count)
    put('likes', legacy.favorite_count)
    put('bookmarks', legacy.bookmark_count)
    if (typeof r.views?.count === 'string' && /^\d{1,13}$/.test(r.views.count)) put('views', views)
    const media = mediaOf(r, legacy)
    const editIds = editIdsOf(r)
    return {
        id: t.id,
        conversationId,
        ...(t.inReplyTo && isTweetId(t.inReplyTo) ? { inReplyTo: t.inReplyTo } : {}),
        ...(quotedId ? { quotedId } : {}),
        ...(quotedScreenName ? { quotedScreenName } : {}),
        ...(editIds ? { editIds } : {}),
        authorId: t.authorId!,
        screenName: t.screenName,
        name,
        ...(isPrivate !== undefined ? { authorPrivate: isPrivate } : {}),
        ...(relation.following !== undefined ? { following: relation.following } : {}),
        text: textOf(r, legacy),
        ...(media ? { media } : {}),
        counts,
        createdAt,
    }
}

// The quoted post's record inside a post's, when X sent it
const quotedResult = (result: any): any => unwrap(result)?.quoted_status_result?.result

// A post's own record in an answer for its page (its entry, tweet-<id>)
export function postResultIn(json: any, id: string): any {
    for (const ins of findInstructions(json) || []) {
        const entries = Array.isArray(ins?.entries) ? ins.entries : ins?.entry ? [ins.entry] : []
        for (const entry of entries) if (entry?.entryId === `tweet-${id}`) return entry?.content?.itemContent?.tweet_results?.result
    }
    return undefined
}

// Every post's own record in an answer, by id: its entries and the posts in
// its reply threads (the check's reads of a reply list)
export function postResultsIn(json: any): Map<string, any> {
    const out = new Map<string, any>()
    const add = (result: any) => {
        const t = readTweetResult(unwrap(result))
        if (t?.kind === 'tweet' && isTweetId(t.id) && !out.has(t.id)) out.set(t.id, result)
    }
    for (const ins of findInstructions(json) || []) {
        const entries = Array.isArray(ins?.entries) ? ins.entries : ins?.entry ? [ins.entry] : []
        for (const entry of entries) {
            add(entry?.content?.itemContent?.tweet_results?.result)
            for (const item of Array.isArray(entry?.content?.items) ? entry.content.items : []) add(item?.item?.itemContent?.tweet_results?.result)
        }
        for (const item of Array.isArray(ins?.moduleItems) ? ins.moduleItems : []) add(item?.item?.itemContent?.tweet_results?.result)
    }
    return out
}

// How the reader relates to a post's author, by X's record of the author:
// a follow, mute or block, and whether the author blocks the reader (X shows
// a blocker's public posts to the accounts it blocks)
export interface Relation extends ReaderRelation {
    blockedBy?: boolean
}
export function relationIn(result: any): Relation {
    const user = unwrap(result)?.core?.user_results?.result
    const by = user?.relationship_perspectives?.blocked_by ?? user?.legacy?.blocked_by
    return { ...(relationOf(user) || {}), ...(by === true ? { blockedBy: true } : {}) }
}

// X marks the post, or its account, as withheld in some countries. Whether
// the user's is one, and what X's page shows them, isn't recorded yet, so a
// check never shows such a post's words (the plan's D3).
export function heldBack(result: any): boolean {
    const r = unwrap(result)
    const user = r?.core?.user_results?.result
    const some = (v: unknown) => Array.isArray(v) && v.length > 0
    return some(r?.legacy?.withheld_in_countries) || !!r?.legacy?.withheld_scope || some(user?.legacy?.withheld_in_countries)
}

// What one of a post page's TweetDetail answers says
export interface ThreadAnswer {
    // the posts it holds and where each sat (the user's own among them)
    posts: Array<{ post: PostRecord; role: Role }>
    // every post id it shows as a post, and the earlier versions of edited ones
    showing: string[]
    // the page's own post: shown, shown as X's notice or nothing (gone), or
    // not in this answer (a later page of replies)
    focal: 'shown' | 'gone' | 'absent'
    conversationId?: string
}

// One of the answers a post page (focalId) loaded: its first, or a later page
// of replies. Only the conversation's parts count: the posts above, the post,
// and the reply threads; X's other modules (related posts, ads) don't.
export function readThreadAnswer(json: any, focalId: string): ThreadAnswer {
    const out: ThreadAnswer = { posts: [], showing: [], focal: 'absent' }
    const showing = new Set<string>()
    const ids = new Set<string>()
    let pastFocal = false
    const take = (result: any, role: Role | 'thread') => {
        const post = readPost(result)
        if (!post) return null
        const where: Role = role === 'thread' ? (post.inReplyTo === focalId ? 'reply' : 'deeper') : role
        showing.add(post.id)
        for (const e of post.editIds || []) showing.add(e)
        if (!ids.has(post.id)) {
            ids.add(post.id)
            out.posts.push({ post, role: where })
        }
        const quoted = readPost(quotedResult(result))
        if (quoted) {
            showing.add(quoted.id)
            for (const e of quoted.editIds || []) showing.add(e)
            if (!ids.has(quoted.id)) {
                ids.add(quoted.id)
                out.posts.push({ post: quoted, role: where === 'post' || where === 'above' ? 'quoted' : 'quoted-reply' })
            }
        }
        return post
    }
    const threadItems = (items: any[]) => {
        for (const item of Array.isArray(items) ? items : []) take(item?.item?.itemContent?.tweet_results?.result, 'thread')
    }
    for (const ins of findInstructions(json) || []) {
        const entries = Array.isArray(ins?.entries) ? ins.entries : ins?.entry ? [ins.entry] : []
        for (const entry of entries) {
            const entryId = String(entry?.entryId || '')
            const content = entry?.content
            const single = /^tweet-(\d{1,25})$/.exec(entryId)
            if (single) {
                const result = content?.itemContent?.tweet_results?.result
                if (single[1] === focalId) {
                    pastFocal = true
                    const post = take(result, 'post')
                    out.focal = post ? 'shown' : 'gone'
                    if (post) out.conversationId = post.conversationId
                } else if (!pastFocal) take(result, 'above')
            } else if (/^conversationthread-/.test(entryId)) threadItems(content?.items)
        }
        // more of one reply's thread ("Show replies")
        if (ins?.type === 'TimelineAddToModule' && /^conversationthread-/.test(String(ins.moduleEntryId || ''))) threadItems(ins.moduleItems)
    }
    out.showing = [...showing]
    return out
}

// --- what the background takes from a page ---

const isHandle = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(s)
const isTime = (t: unknown, now: number): t is number => typeof t === 'number' && Number.isFinite(t) && t >= EARLIEST && t <= now + DAY

// One copy as a page sent it, checked field by field, or null. Text and names
// are cut to size, never refused for it; anything else out of shape is refused.
export function cleanCopy(raw: any, now: number): PageCopy | null {
    if (!raw || typeof raw !== 'object') return null
    if (!isTweetId(raw.id) || !isTweetId(raw.conversationId) || !isTweetId(raw.authorId) || !isHandle(raw.screenName)) return null
    if (!ROLES.has(raw.role) || !isTime(raw.createdAt, now) || !isTime(raw.seen, now)) return null
    if (raw.inReplyTo !== undefined && !isTweetId(raw.inReplyTo)) return null
    if (raw.quotedId !== undefined && !isTweetId(raw.quotedId)) return null
    if (raw.quotedScreenName !== undefined && !isHandle(raw.quotedScreenName)) return null
    if (raw.editIds !== undefined && !(Array.isArray(raw.editIds) && raw.editIds.length <= MAX_EDITS && raw.editIds.every(isTweetId) && raw.editIds.includes(raw.id))) return null
    if (typeof raw.text !== 'string' || typeof raw.name !== 'string') return null
    const counts: Counts = {}
    if (raw.counts !== undefined && (typeof raw.counts !== 'object' || raw.counts === null)) return null
    for (const k of ['replies', 'reposts', 'quotes', 'likes', 'bookmarks', 'views'] as const) {
        const v = raw.counts?.[k]
        if (v === undefined) continue
        const n = whole(v)
        if (n === undefined) return null
        counts[k] = n
    }
    let media: Media | undefined
    if (raw.media !== undefined) {
        const m = raw.media
        if (!m || typeof m !== 'object' || ![m.photos, m.videos, m.gifs].every(v => whole(v) !== undefined && v < 100) || typeof m.poll !== 'boolean') return null
        media = { photos: m.photos, videos: m.videos, gifs: m.gifs, poll: m.poll }
    }
    for (const k of ['authorPrivate', 'following'] as const) if (raw[k] !== undefined && typeof raw[k] !== 'boolean') return null
    return {
        id: raw.id,
        conversationId: raw.conversationId,
        ...(raw.inReplyTo ? { inReplyTo: raw.inReplyTo } : {}),
        ...(raw.quotedId ? { quotedId: raw.quotedId } : {}),
        ...(raw.quotedScreenName ? { quotedScreenName: raw.quotedScreenName } : {}),
        ...(raw.editIds ? { editIds: [...raw.editIds] } : {}),
        authorId: raw.authorId,
        screenName: raw.screenName,
        name: raw.name.slice(0, MAX_NAME),
        ...(raw.authorPrivate !== undefined ? { authorPrivate: raw.authorPrivate } : {}),
        ...(raw.following !== undefined ? { following: raw.following } : {}),
        text: raw.text.slice(0, MAX_TEXT),
        ...(media ? { media } : {}),
        counts,
        createdAt: raw.createdAt,
        role: raw.role,
        seen: Math.min(raw.seen, now),
    }
}

// The chain: a kept post sits in the page post's conversation, where its role
// says (above it, the post, a reply, a reply to a reply), or is quoted by one
// that does, in the same message. `conversationId` is the page post's.
export function inChain(copies: PageCopy[], post: string, conversationId: string): PageCopy[] {
    const placed = (c: PageCopy): boolean => {
        if (c.conversationId !== conversationId) return false
        switch (c.role) {
            case 'post':
                return c.id === post
            case 'above':
                return isNewer(post, c.id)
            case 'reply':
                return c.inReplyTo === post && isNewer(c.id, post)
            case 'deeper':
                return !!c.inReplyTo && c.inReplyTo !== post && isNewer(c.id, post)
            default:
                return false
        }
    }
    const inPlace = copies.filter(placed)
    const quoting = (roles: Role[], id: string) => inPlace.some(c => roles.includes(c.role) && c.quotedId === id)
    const quoted = copies.filter(
        c => (c.role === 'quoted' && quoting(['post', 'above'], c.id)) || (c.role === 'quoted-reply' && quoting(['reply', 'deeper'], c.id)),
    )
    return [...inPlace, ...quoted]
}

// x.com/<user>/status/<id>, and the photo or video view over it: the post's id
export function statusIdFromUrl(url: string | undefined): string | null {
    const m = String(url || '').match(/^https:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{1,25})(?:\/(?:photo|video)\/\d{1,2})?\/?(?:[?#].*)?$/)
    return m ? m[1] : null
}

const encoder = new TextEncoder()
// A record's size: its JSON in UTF-8, roughly what it takes on disk
export const sizeOf = (record: object): number => encoder.encode(JSON.stringify(record)).length
