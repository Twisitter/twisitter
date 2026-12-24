// The personal archive in the background: its settings, the copies x.com
// tabs send, the note's count, and "Check them".
//
// Off by default. On, an x.com tab on a post's page sends the posts it showed
// the user (archive-page.ts); they're kept here, in the background's own
// IndexedDB (archive-store.ts), and never leave the browser. A later visit to
// that post asks how many it no longer shows, and a click on the note's
// button checks them as the user (archive-check.ts).
//
// Messages from x.com pages are untrusted. An archive message counts only
// from a tab on the browser's main cookies, on the post's page (or there
// within the last minute), whose page says it's signed in as the user, with
// no second account signing in. Every field is checked, and a kept post must
// sit in the page post's conversation (archive-copy.ts).
//
// Nothing about it goes in the diagnostic log.

import api from './api'
import { USER_READS_CAP } from './account-check'
import { cleanCopy, COUNTED_ROLES, inChain, sizeOf, statusIdFromUrl, type PostRecord } from './archive-copy'
import { MAX_READS_PER_CLICK, pickCandidates, runArchiveCheck, WITH_TEXT, type ArchiveResult } from './archive-check'
import { archiveUsage, clearArchive, copiesOnPage, dropCopies, keepCopies, pruneArchive, type Copy } from './archive-store'
import { checkRunning, claimCheck, releaseCheck } from './busy'
import { isConnecting } from './connect'
import { accountTrouble, readAsUserNoted } from './monitor'
import { readsInWindow } from './requests'
import { inMainCookieStore } from './senders'
import { DAY, getLocal, HOUR, KEYS, MINUTE, oneAtATime, setLocal, type Me } from './store'
import { isTweetId } from './x-api'

export const ARCHIVE_DAYS = [7, 30, 90] as const
export type ArchiveDays = (typeof ARCHIVE_DAYS)[number]
export interface ArchiveSettings {
    on: boolean
    days: ArchiveDays
    // anything read before this that arrives later is dropped: the last
    // turn-on, turn-off or clear
    resetAt: number
}
const DEFAULT_DAYS: ArchiveDays = 30

// Limits on what pages send
export const MAX_PER_MESSAGE = 100
export const VISIT_POSTS = 1000
export const VISIT_BYTES = 2 * 1024 * 1024
export const DAY_BYTES = 20 * 1024 * 1024
export const CAP_BYTES = 250 * 1024 * 1024
// the ids a page may say it shows
const MAX_SHOWING = 5000
export const ARCHIVE_ALARM = 'archive-prune'

export async function archiveSettings(): Promise<ArchiveSettings> {
    const s = await getLocal<any>(KEYS.archive, null)
    return {
        on: s?.on === true,
        days: ARCHIVE_DAYS.includes(s?.days) ? s.days : DEFAULT_DAYS,
        resetAt: typeof s?.resetAt === 'number' && Number.isFinite(s.resetAt) ? s.resetAt : 0,
    }
}

// The store's changes go one at a time: keeps, drops, clears and prunes
const inTurn = <T>(task: () => Promise<T>): Promise<T> => oneAtATime('archive', task)

// x.com tabs hear that the archive was turned on or off, or cleared
async function tellTabs() {
    const tabs = await api.tabs.query({ url: 'https://x.com/*' }).catch(() => [] as chrome.tabs.Tab[])
    for (const tab of tabs) if (tab.id != null) api.tabs.sendMessage(tab.id, { action: 'archive-changed' }).catch(() => {})
}

// --- the popup ---

export async function archiveView() {
    const s = await archiveSettings()
    const usage = await archiveUsage().catch(() => null)
    return { on: s.on, days: s.days, usage }
}

// Turning it on or off starts afresh: a read from before arriving late is
// dropped, as is one made while it was off. Fewer days prunes at once.
export async function setArchive(change: { on?: unknown; days?: unknown }) {
    await inTurn(async () => {
        const was = await archiveSettings()
        const on = typeof change.on === 'boolean' ? change.on : was.on
        const days = ARCHIVE_DAYS.includes(change.days as ArchiveDays) ? (change.days as ArchiveDays) : was.days
        const now = Date.now()
        await setLocal(KEYS.archive, { on, days, resetAt: on !== was.on ? now : was.resetAt })
        if (was.on && !on) await forgetPlaces()
        if (days < was.days) await pruneArchive(days, CAP_BYTES, now).catch(() => {})
    })
    await tellTabs()
    return { ok: true }
}

// Every copy goes, at once; reads from before arriving later are dropped
export async function clearArchiveNow() {
    await inTurn(async () => {
        const was = await archiveSettings()
        await setLocal(KEYS.archive, { ...was, resetAt: Date.now() })
        await clearArchive()
        await api.storage.local.remove([KEYS.archiveDay, KEYS.archiveRoom])
        await forgetReached()
    })
    await tellTabs()
    return { ok: true }
}

// --- the tabs' places ---

// Each x.com tab's post page now, and the ones it left within the last minute
// (a page's last keeps can arrive after it moved on), and what this visit to
// the post kept. Chrome keeps it in storage.session, which outlives a worker
// restart; Firefox's background page doesn't restart.
interface TabState {
    post: string
    left: Array<{ post: string; at: number }>
    visit: { post: string; count: number; bytes: number }
}
const TABS_KEY = 'archive_tabs'
const tabStates = new Map<number, TabState>()
let tabsLoaded: Promise<void> | null = null
const sessionArea = (): any => (__BUILT_FOR__ === 'chrome' ? (api as any).storage?.session : null)
const loadTabs = () =>
    (tabsLoaded ??= (async () => {
        const area = sessionArea()
        if (!area?.get) return
        const got = await area.get(TABS_KEY).catch(() => null)
        const all = got?.[TABS_KEY]
        if (all && typeof all === 'object')
            for (const [k, v] of Object.entries(all)) if (!tabStates.has(Number(k)) && v && typeof v === 'object') tabStates.set(Number(k), v as TabState)
    })())
const saveTabs = async () => {
    const area = sessionArea()
    if (area?.set) await area.set({ [TABS_KEY]: Object.fromEntries(tabStates) }).catch(() => {})
}

// The tab is on `url` now (a message from it, or the tab's own update)
async function tabAt(tabId: number, url: string, now = Date.now()) {
    await loadTabs()
    const post = statusIdFromUrl(url) || ''
    const was = tabStates.get(tabId)
    if (was && was.post === post) return
    const left = [...(was?.post ? [{ post: was.post, at: now }] : []), ...(was?.left || [])].filter(l => now - l.at < MINUTE).slice(0, 5)
    tabStates.set(tabId, { post, left, visit: was?.visit && was.visit.post === post ? was.visit : { post, count: 0, bytes: 0 } })
    await saveTabs()
}
// Only while it's on: off, nothing about the posts a tab opens is kept
export async function noteTabUrl(tabId: number, url: string) {
    if ((await archiveSettings()).on) await tabAt(tabId, url)
}
export async function forgetArchiveTab(tabId: number) {
    await loadTabs()
    if (tabStates.delete(tabId)) await saveTabs()
}

// Turned off: the tabs' places, the posts counted and what checks reached go
// too
async function forgetPlaces() {
    await loadTabs()
    tabStates.clear()
    counted = Promise.resolve({})
    reached = Promise.resolve({})
    const area = sessionArea()
    if (area?.remove) await area.remove([TABS_KEY, COUNTED_KEY, REACHED_KEY]).catch(() => {})
}

// Whether a message about `post` may come from this tab now
async function onPost(tabId: number, url: string, post: string, now = Date.now()): Promise<boolean> {
    await tabAt(tabId, url, now)
    const state = tabStates.get(tabId)
    return !!state && (state.post === post || state.left.some(l => l.post === post && now - l.at < MINUTE))
}

// --- what pages send ---

interface PageSender {
    me: Me
    post: string
    tabId: number
}

// An archive message from an x.com tab (background.ts checked it's one):
// who the user is, and the post it's about, or null for a message that
// doesn't count
async function pageSender(msg: any, sender: chrome.runtime.MessageSender): Promise<PageSender | null> {
    const tab = sender.tab
    if (!tab || tab.id == null || !inMainCookieStore(tab)) return null
    if (!isTweetId(msg?.post) || !isTweetId(msg?.pageUserId)) return null
    // off, nothing is kept, the tab's place included
    if (!(await archiveSettings()).on) return null
    if (await isConnecting()) return null
    const me = await getLocal<Me | null>(KEYS.me, null)
    if (!me || msg.pageUserId !== me.userId) return null
    // x.com here is signed in to the second account for now
    if ((await accountTrouble('user'))?.state === 'other_account') return null
    // the tab's own address: the page's (sender.url) stays the one it
    // loaded at, while X moves between pages without a load
    if (!(await onPost(tab.id, String(tab.url || sender.url || ''), msg.post))) return null
    return { me, post: msg.post, tabId: tab.id }
}

const idList = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.slice(0, max).filter(isTweetId) : [])
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10)

const isQuotaError = (e: any) => e?.name === 'QuotaExceededError'

// A full disk, or the browser's share of it: the oldest fifth goes, once.
// Until a keep gets through again, a later failure makes no more room, since
// the disk is full for other reasons and pruning again would only empty the
// archive. Kept in storage, as the worker stops between keeps.
async function makeRoomOnce(days: number): Promise<boolean> {
    if (await getLocal<boolean>(KEYS.archiveRoom, false)) return false
    await setLocal(KEYS.archiveRoom, true)
    const { bytes } = await archiveUsage()
    await pruneArchive(days, Math.floor(bytes * 0.8), Date.now())
    return true
}

// The cap holds between the daily prunes too, checked at most once a minute
let capCheckedAt = -Infinity
async function keepUnderCap(days: number, now: number) {
    if (now - capCheckedAt < MINUTE) return
    capCheckedAt = now
    if ((await archiveUsage()).bytes > CAP_BYTES) await pruneArchive(days, CAP_BYTES, now)
}

// Posts a page showed the user: checked, in the chain, under the visit's and
// the day's limits, and read after the last turn-on, turn-off or clear
async function onKeep(msg: any, sender: chrome.runtime.MessageSender) {
    const who = await pageSender(msg, sender)
    if (!who || !Array.isArray(msg.copies) || msg.copies.length > MAX_PER_MESSAGE || !isTweetId(msg.conversationId)) return { ok: false }
    return inTurn(async () => {
        const settings = await archiveSettings()
        if (!settings.on) return { ok: false }
        const now = Date.now()
        const clean = (msg.copies as unknown[])
            .map(c => cleanCopy(c, now))
            .filter(c => !!c && c.authorId !== who.me.userId && c.seen >= settings.resetAt) as NonNullable<ReturnType<typeof cleanCopy>>[]
        const chained = inChain(clean, who.post, msg.conversationId)
        // the visit's and the day's limits: what doesn't fit isn't kept
        await loadTabs()
        const state = tabStates.get(who.tabId)
        const visit = state && state.visit.post === who.post ? state.visit : { post: who.post, count: 0, bytes: 0 }
        const stored = await getLocal<any>(KEYS.archiveDay, null)
        const day = stored?.day === dayOf(now) && typeof stored.bytes === 'number' ? stored : { day: dayOf(now), bytes: 0 }
        const batch = []
        let size = 0
        for (const c of chained) {
            const bytes = sizeOf(c)
            if (visit.count + batch.length + 1 > VISIT_POSTS || visit.bytes + size + bytes > VISIT_BYTES || day.bytes + size + bytes > DAY_BYTES) break
            batch.push(c)
            size += bytes
        }
        if (!batch.length) return { ok: true, kept: 0 }
        let kept: { kept: number; bytes: number }
        try {
            kept = await keepCopies(batch, who.post, who.me.userId)
        } catch (e) {
            if (!isQuotaError(e) || !(await makeRoomOnce(settings.days))) throw e
            kept = await keepCopies(batch, who.post, who.me.userId)
        }
        await api.storage.local.remove(KEYS.archiveRoom)
        visit.count += batch.length
        visit.bytes += size
        if (state) {
            state.visit = visit
            await saveTabs()
        }
        await setLocal(KEYS.archiveDay, { day: day.day, bytes: day.bytes + size })
        await keepUnderCap(settings.days, now).catch(() => {})
        return { ok: true, kept: kept.kept }
    })
}

// The copies this account read on the post's page, within the days kept,
// that the page doesn't show now: the post, the posts above it and those
// quoted in them, and direct replies
async function missingOn(post: string, readerId: string, showing: Set<string>, settings: ArchiveSettings, now: number): Promise<Copy[]> {
    const copies = await copiesOnPage(post)
    return copies.filter(c => {
        const role = c.pages.find(p => p.post === post)?.role
        return (
            !!role &&
            COUNTED_ROLES.has(role) &&
            c.readerId === readerId &&
            now - c.lastSeen < settings.days * DAY &&
            !showing.has(c.id) &&
            !(c.editIds || []).some(e => showing.has(e))
        )
    })
}

// The posts counted for in the last hour. The page says which post it's on
// and what it shows, so a page script could ask about threads it names, one
// at a time; past COUNTED_PER_HOUR posts an hour, no more are counted. Kept
// beside the tabs' places.
const COUNTED_PER_HOUR = 200
const COUNTED_KEY = 'archive_counted'
let counted: Promise<Record<string, number>> | null = null
async function mayCount(post: string, now: number): Promise<boolean> {
    counted ??= (async () => {
        const area = sessionArea()
        const got = area?.get ? await area.get(COUNTED_KEY).catch(() => null) : null
        const all = got?.[COUNTED_KEY]
        return all && typeof all === 'object' ? (all as Record<string, number>) : {}
    })()
    const posts = await counted
    // an hour old, or from a clock since set back
    for (const [p, at] of Object.entries(posts)) if (!(now - at < HOUR) || at > now) delete posts[p]
    if (posts[post] !== undefined) return true
    if (Object.keys(posts).length >= COUNTED_PER_HOUR) return false
    posts[post] = now
    const area = sessionArea()
    if (area?.set) await area.set({ [COUNTED_KEY]: posts }).catch(() => {})
    return true
}

// How many of the posts the user read here the page doesn't show now, and how
// many of those are direct replies, which X may still have to load. The page
// says what it shows, so this only decides whether the note appears, and its
// count.
async function onCount(msg: any, sender: chrome.runtime.MessageSender) {
    const who = await pageSender(msg, sender)
    const settings = await archiveSettings()
    if (!who || !settings.on) return { ok: false }
    if (!(await mayCount(who.post, Date.now()))) return { ok: false }
    const showing = new Set(idList(msg.showing, MAX_SHOWING))
    const missing = await missingOn(who.post, who.me.userId, showing, settings, Date.now())
    return { ok: true, count: missing.length, replies: missing.filter(c => c.pages.some(p => p.post === who.post && p.role === 'reply')).length }
}

// The posts checks on a post reached in the last hour, oldest first, so the
// next click there checks the others first. Kept beside the tabs' places.
const REACHED_KEY = 'archive_checked'
const REACHED_POSTS = 50
const REACHED_IDS = 500
type Reached = Record<string, { at: number; ids: string[] }>
let reached: Promise<Reached> | null = null
const loadReached = () =>
    (reached ??= (async () => {
        const area = sessionArea()
        const got = area?.get ? await area.get(REACHED_KEY).catch(() => null) : null
        const all = got?.[REACHED_KEY]
        return all && typeof all === 'object' ? (all as Reached) : {}
    })())
async function reachedOn(post: string, now: number): Promise<Set<string>> {
    const had = (await loadReached())[post]
    return new Set(had && now - had.at < HOUR && had.at <= now && Array.isArray(had.ids) ? had.ids : [])
}
// `around`: every post here had been reached, so this check began again
async function noteReached(post: string, ids: string[], around: boolean, now: number) {
    const all = await loadReached()
    // an hour old, or from a clock since set back
    for (const [p, r] of Object.entries(all)) if (!(now - r.at < HOUR) || r.at > now) delete all[p]
    const had = around ? [] : all[post]?.ids || []
    all[post] = { at: now, ids: [...new Set([...had, ...ids])].slice(-REACHED_IDS) }
    for (const [p] of Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(REACHED_POSTS)) delete all[p]
    const area = sessionArea()
    if (area?.set) await area.set({ [REACHED_KEY]: all }).catch(() => {})
}
async function forgetReached() {
    reached = Promise.resolve({})
    const area = sessionArea()
    if (area?.remove) await area.remove(REACHED_KEY).catch(() => {})
}

// Why the next read shouldn't go now, if there's a reason: the account
// check's guards (account-check.ts whyStop), and the archive turned off
async function whyStop(meId: string): Promise<string | null> {
    if (await isConnecting()) return 'connecting'
    if ((await getLocal<Me | null>(KEYS.me, null))?.userId !== meId) return 'account_changed'
    const trouble = await accountTrouble('user')
    if (trouble) return trouble.state
    if ((await readsInWindow('user')) >= USER_READS_CAP) return 'read_limit'
    if (!(await archiveSettings()).on) return 'turned_off'
    return null
}

// What a result shows of a post: never its ids, never anything for a result
// that shows no words
const shownPost = (p: PostRecord) => ({
    name: p.name,
    screenName: p.screenName,
    text: p.text,
    ...(p.media ? { media: p.media } : {}),
    counts: p.counts,
    createdAt: p.createdAt,
    ...(p.quotedScreenName ? { quotedScreenName: p.quotedScreenName } : {}),
})
const resultView = (r: ArchiveResult) => ({
    role: r.role,
    finding: r.finding,
    readAt: r.readAt,
    ...(r.section ? { section: r.section } : {}),
    ...(r.post && WITH_TEXT.has(r.finding) ? { post: shownPost(r.post) } : {}),
    ...(r.stop ? { stop: r.stop } : {}),
})

// "Check them": a click in the note (the page checked it was a person's).
// It answers when the check ends; the note hears its progress meanwhile.
async function onCheck(msg: any, sender: chrome.runtime.MessageSender) {
    const who = await pageSender(msg, sender)
    const settings = await archiveSettings()
    if (!who || !settings.on) return { ok: false, error: 'not_here' }
    // one check at a time, this kind or an account check (busy.ts)
    if (checkRunning()) return { ok: false, error: 'already_checking' }
    if (await accountTrouble('user')) return { ok: false, error: 'user_trouble' }
    if ((await readsInWindow('user')) > USER_READS_CAP - MAX_READS_PER_CLICK) return { ok: false, error: 'read_limit' }
    const now = Date.now()
    const missing = await missingOn(who.post, who.me.userId, new Set(idList(msg.showing, MAX_SHOWING)), settings, now)
    if (!missing.length) return { ok: true, results: [], more: 0 }
    if (!claimCheck('archive')) return { ok: false, error: 'already_checking' }
    try {
        // the posts checks here reached lately go last; all of them, and it
        // goes around again
        let done = await reachedOn(who.post, now)
        const around = missing.every(c => done.has(c.id))
        if (around) done = new Set()
        const candidates = pickCandidates(missing, who.post, done)
        // the conversation's first post, from a copy in it
        const rootId = (await copiesOnPage(who.post)).find(c => c.pages.some(p => p.post === who.post && !p.role.startsWith('quoted')))?.conversationId
        const run = await runArchiveCheck({
            read: readAsUserNoted,
            post: who.post,
            rootId,
            candidates,
            guard: () => whyStop(who.me.userId),
            progress: (done, total) => void api.tabs.sendMessage(who.tabId, { action: 'archive-progress', post: who.post, done, total })?.catch?.(() => {}),
        })
        if (run.drop.length) await inTurn(() => dropCopies(run.drop, Date.now()))
        // every post it got to, those it couldn't say about included, so a
        // post that ends "unknown" each time can't hold the others back. Not
        // when the archive was turned off or cleared meanwhile: what checks
        // reached went then.
        const after = await archiveSettings()
        if (after.on && after.resetAt === settings.resetAt) await noteReached(who.post, run.checked, around, Date.now())
        return { ok: true, results: run.results.map(resultView), more: missing.length - candidates.length, ...(run.stop ? { stop: run.stop } : {}) }
    } finally {
        releaseCheck('archive')
    }
}

// Whether this tab's page may keep and show the archive's note now
async function onState(msg: any, sender: chrome.runtime.MessageSender) {
    const settings = await archiveSettings()
    if (!settings.on) return { on: false }
    const tab = sender.tab
    if (!tab || !inMainCookieStore(tab) || !isTweetId(msg?.pageUserId) || (await isConnecting())) return { on: false }
    const me = await getLocal<Me | null>(KEYS.me, null)
    return { on: !!me && me.userId === msg.pageUserId }
}

// The archive's messages from x.com tabs; undefined for any other
export function archivePageMessage(msg: any, sender: chrome.runtime.MessageSender): Promise<unknown> | undefined {
    switch (msg?.action) {
        case 'archive-state':
            return onState(msg, sender)
        case 'archive-keep':
            return onKeep(msg, sender)
        case 'archive-count':
            return onCount(msg, sender)
        case 'archive-check':
            return onCheck(msg, sender)
        case 'archive-open':
            // the note's "Twisitter note": Twisitter's own page, in a tab
            return api.tabs.create({ url: api.runtime.getURL('src/popup.html#archive') }).then(() => ({ ok: true }))
    }
    return undefined
}

// --- pruning ---

// Copies not seen for the days kept go, daily (an alarm, and the background's
// start when the last prune is a day old), and the cap holds
export async function pruneArchiveNow(force = false, now = Date.now()) {
    if (!force && now - (await getLocal<number>(KEYS.archivePrunedAt, 0)) < DAY) return
    await setLocal(KEYS.archivePrunedAt, now)
    const { days } = await archiveSettings()
    await inTurn(() => pruneArchive(days, CAP_BYTES, now))
}

export async function ensureArchiveAlarm() {
    if (!(await api.alarms.get(ARCHIVE_ALARM).catch(() => null))) await api.alarms.create(ARCHIVE_ALARM, { delayInMinutes: 60, periodInMinutes: 24 * 60 })
}
