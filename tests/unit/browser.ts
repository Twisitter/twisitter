// A stand-in for the extension APIs the background uses (storage, the header
// rule, the badge, notifications, tabs and scripts), and for fetch, so a round can run here as it would in the
// worker. X's answers come from a table keyed like fakeRead's, with who asked:
// "second TweetDetail:<focal>:<cursor>" for a marked read, "user ..." for one
// with the browser's own cookies.

import { vi } from 'vitest'
import type { XAnswer } from '../../src/src/x-api'

export const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

export type Route = XAnswer | ((key: string) => XAnswer | Promise<XAnswer>)

// A storage area over `bag`, which hands out copies, as the real one does
const area = (bag: Record<string, any>) => ({
    get: async (k: string | string[]) => {
        const keys = Array.isArray(k) ? k : [k]
        return Object.fromEntries(keys.filter(x => x in bag).map(x => [x, structuredClone(bag[x])]))
    },
    set: async (o: Record<string, unknown>) => void Object.assign(bag, structuredClone(o)),
    remove: async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach(x => delete bag[x]),
})

export function fakeBrowser() {
    const store: Record<string, any> = {}
    // storage.session, which is in memory only
    const session: Record<string, any> = {}
    const rules: any[] = []
    const fetched: string[] = []
    let routes: Record<string, Route> = {}
    // tabs a test lays out, and each call made on tabs and scripts
    const openTabs: FakeTab[] = []
    const tabCalls: string[] = []
    // tabs whose content script answers a ping, and tabs that take no scripts
    const pinged = new Set<number>()
    const refusing = new Set<number>()
    // x.com's cookies in the browser, by name; ones the browser won't take
    // back; and how long putting one back takes
    const cookieJar = new Map<string, string>()
    const refusedCookies = new Set<string>()
    let cookieDelayMs = 0
    // the notifications shown, in order
    const notes: Array<{ title: string; message: string }> = []
    // the number on the icon now
    const badge = { text: '' }
    let nextTab = 100
    const tabById = (id: number) => {
        const t = openTabs.find(x => x.id === id)
        if (!t) throw new Error(`No tab with id: ${id}.`)
        return t
    }
    const scriptInto = (tabId: number, call: string) => {
        if (refusing.has(tabId)) throw new Error('Cannot access contents of the page.')
        tabCalls.push(call)
    }
    ;(globalThis as any).chrome = {
        runtime: {
            id: EXTENSION_ID,
            getURL: (p: string) => `chrome-extension://${EXTENSION_ID}/${p}`,
            getManifest: () => ({ version: '0.0.1' }),
        },
        storage: {
            local: area(store),
            session: area(session),
        },
        action: { setBadgeText: async ({ text }: { text: string }) => void (badge.text = text), setBadgeBackgroundColor: async () => {} },
        notifications: { create: async (_id: string, o: { title: string; message: string }) => void notes.push({ title: o.title, message: o.message }) },
        declarativeNetRequest: {
            getSessionRules: async () => structuredClone(rules),
            updateSessionRules: async ({ removeRuleIds = [], addRules = [] }: { removeRuleIds?: number[]; addRules?: any[] }) => {
                for (let i = rules.length - 1; i >= 0; i--) if (removeRuleIds.includes(rules[i].id)) rules.splice(i, 1)
                rules.push(...structuredClone(addRules))
            },
        },
        tabs: {
            query: async ({ url }: { url?: string } = {}) => structuredClone(openTabs.filter(t => !url || t.url.startsWith(url.replace(/\*$/, '')))),
            get: async (id: number) => structuredClone(tabById(id)),
            create: async ({ url, active, openerTabId, windowId }: { url: string; active?: boolean; openerTabId?: number; windowId?: number }) => {
                const t: FakeTab = { id: nextTab++, url, active: active !== false, windowId: windowId ?? 1, ...(openerTabId != null && { openerTabId }) }
                openTabs.push(t)
                tabCalls.push(`create ${t.id} ${url}${active === false ? ' background' : ''}`)
                return structuredClone(t)
            },
            update: async (id: number, { url, active }: { url?: string; active?: boolean }) => {
                const t = tabById(id)
                if (url) t.url = url
                if (active) t.active = true
                tabCalls.push(`update ${id}${url ? ` ${url}` : ''}${active ? ' front' : ''}`)
                return structuredClone(t)
            },
            reload: async (id: number) => void tabCalls.push(`reload ${tabById(id).id}`),
            sendMessage: async (id: number, msg: any) => {
                if (!pinged.has(id)) throw new Error('Could not establish connection. Receiving end does not exist.')
                return msg?.action === 'ping' ? { ok: true } : undefined
            },
        },
        cookies: {
            get: async ({ name }: { url: string; name: string }) => (cookieJar.has(name) ? { name, value: cookieJar.get(name), domain: '.x.com' } : null),
            getAll: async () =>
                [...cookieJar].map(([name, value]) => ({ name, value, domain: '.x.com', path: '/', secure: true, httpOnly: name === 'auth_token', hostOnly: false, session: false, expirationDate: 4e9 })),
            remove: async ({ name }: { name: string }) => {
                cookieJar.delete(name)
                tabCalls.push(`cookie out ${name}`)
                return { name }
            },
            set: async ({ name, value }: { name: string; value: string }) => {
                if (cookieDelayMs) await new Promise(r => setTimeout(r, cookieDelayMs))
                if (refusedCookies.has(name)) return null
                cookieJar.set(name, value)
                tabCalls.push(`cookie in ${name}=${value}`)
                return { name, value }
            },
        },
        scripting: {
            executeScript: async ({ target, files, world }: { target: { tabId: number }; files: string[]; world?: string }) =>
                void scriptInto(target.tabId, `script ${target.tabId} ${files.join(',')}${world ? ` ${world}` : ''}`),
            insertCSS: async ({ target, files }: { target: { tabId: number }; files: string[] }) => void scriptInto(target.tabId, `css ${target.tabId} ${files.join(',')}`),
        },
    }
    ;(globalThis as any).fetch = async (url: string) => {
        const u = new URL(url)
        const v = JSON.parse(u.searchParams.get('variables') || '{}')
        const who = u.searchParams.has('tw_as') ? 'second' : 'user'
        const key = `${who} ${u.pathname.split('/').pop()}:${v.focalTweetId || v.rootTweetId || v.userId || ''}:${v.cursor || ''}`
        fetched.push(key)
        const route = routes[key]
        const answer: XAnswer = route === undefined ? { status: 404 } : typeof route === 'function' ? await route(key) : route
        // what readAnswer reads of a Response
        return { status: answer.status, headers: { get: () => null }, text: async () => (answer.json === undefined ? '' : JSON.stringify(answer.json)) }
    }
    return {
        store,
        session,
        rules,
        fetched,
        openTabs,
        tabCalls,
        pinged,
        refusing,
        cookieJar,
        refusedCookies,
        notes,
        badge,
        slowCookies(ms: number) {
            cookieDelayMs = ms
        },
        answer(table: Record<string, Route>) {
            routes = table
        },
        reset() {
            for (const bag of [store, session]) for (const k of Object.keys(bag)) delete bag[k]
            rules.length = 0
            fetched.length = 0
            routes = {}
            openTabs.length = 0
            tabCalls.length = 0
            pinged.clear()
            refusing.clear()
            cookieJar.clear()
            refusedCookies.clear()
            cookieDelayMs = 0
            notes.length = 0
            badge.text = ''
            nextTab = 100
        },
    }
}

export interface FakeTab {
    id: number
    url: string
    active: boolean
    windowId: number
    discarded?: boolean
    openerTabId?: number
}

// Runs `work` with fake timers moving on, so the reads' 2.5 s pacing and the
// rounds' waits pass at once
export async function settle<T>(work: Promise<T>): Promise<T> {
    let done = false
    work.then(
        () => (done = true),
        () => (done = true),
    )
    // each test first waits out the reads of those before it in the file, which
    // adds up (requests.ts keeps lastReadAt)
    for (let i = 0; i < 4000 && !done; i++) await vi.advanceTimersByTimeAsync(500)
    return work
}
