// The personal archive in an x.com tab (the content script's part). It makes
// no requests to X.
//
// On a post's page, with the archive on and the page signed in as the user:
// - the page hook passes each of the page's answers for the post
//   (inject.ts); the posts in them are held until each one's article shows
//   its content on screen, then sent to the background to keep (posts behind
//   one of X's interstitials only once opened, never the user's own);
// - once the answers pause, the background says how many of the posts the
//   user read here before the page doesn't show now, and the note says so
//   (archive-note.ts), with a button to check them;
// - a person's click on it asks the background to check them as the user,
//   and the note shows what it found for ten minutes.

import { readThreadAnswer, statusIdFromUrl, type PageCopy, type PostRecord, type Role } from './archive-copy'
import { ArchiveNote, type NoteView, type ResultView } from './archive-note'
import { articleTweetId } from './note'

// How long the answers pause before the note counts, and keeps wait to go
// together
const COUNT_AFTER_MS = 1000
const FLUSH_AFTER_MS = 1000
// What a check found shows this long, then the note counts again
export const RESULTS_MS = 10 * 60 * 1000
const MAX_PER_MESSAGE = 100
const MAX_SHOWING = 5000
// the post pages this tab remembers, for a return to one X serves from its cache
const MAX_VISITS = 20

const CHECK_ERRORS: Record<string, string> = {
    already_checking: 'Another check is running. Try again in a minute.',
    read_limit: 'Twisitter keeps under a set number of reads per 15 minutes. Try again later.',
    user_trouble: 'X isn’t taking reads with your account right now.',
    not_here: 'Twisitter can’t check from this page.',
}

interface Visit {
    post: string
    conversationId?: string
    // the page's own post: shown, shown as X's notice or nothing, or not seen yet
    focal: 'shown' | 'gone' | 'absent'
    // every post id the page's answers showed
    showing: Set<string>
    // posts waiting for their article on screen, and the posts each quotes
    pending: Map<string, { post: PostRecord; role: Role }>
    quotes: Map<string, string>
    // articles seen on screen with their content, and when
    onScreen: Map<string, number>
    outbox: PageCopy[]
    sent: Set<string>
    answers: number
    count: number
    again: boolean
    problem?: string
    checking?: { done: number; total: number }
    results?: { at: number; items: ResultView[]; more: number; stop?: string }
}

export interface ArchivePage {
    onAnswer(msg: { focalTweetId?: unknown; text?: unknown }): void
    onChanged(): void
    onProgress(msg: { post?: unknown; done?: unknown; total?: unknown }): void
}

export function startArchive(send: (msg: Record<string, unknown>) => Promise<any>, pageUser: () => string | null): ArchivePage {
    let on: boolean | null = null
    let asking: Promise<void> | null = null
    // answers that came before the background said whether the archive is on
    let early: Array<{ focalTweetId?: unknown; text?: unknown }> = []
    const visits = new Map<string, Visit>()
    const note = new ArchiveNote({ check: () => void checkNow(), open: () => void send({ action: 'archive-open' }) })
    let countTimer: ReturnType<typeof setTimeout> | undefined
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    let foldTimer: ReturnType<typeof setTimeout> | undefined

    const postNow = () => statusIdFromUrl(location.href)
    const visitFor = (post: string): Visit => {
        let v = visits.get(post)
        if (!v) {
            v = { post, focal: 'absent', showing: new Set(), pending: new Map(), quotes: new Map(), onScreen: new Map(), outbox: [], sent: new Set(), answers: 0, count: 0, again: false }
            visits.set(post, v)
            if (visits.size > MAX_VISITS) visits.delete(visits.keys().next().value!)
        }
        return v
    }
    const current = (): Visit | undefined => {
        const post = postNow()
        return post ? visits.get(post) : undefined
    }

    const askOn = () =>
        (asking ??= (async () => {
            const user = pageUser()
            const r = user ? await send({ action: 'archive-state', pageUserId: user }) : null
            on = !!r?.on
            asking = null
            if (!on) {
                visits.clear()
                note.remove()
            }
            const waiting = early
            early = []
            if (on) {
                for (const msg of waiting) onAnswer(msg)
                // the articles already drawn: watched from now
                schedule()
            }
        })())

    // --- what the page loaded ---

    function onAnswer(msg: { focalTweetId?: unknown; text?: unknown }) {
        if (on === false) return
        if (on === null) {
            // the page says who's signed in once it has loaded
            if (early.length < 10) early.push(msg)
            if (document.readyState !== 'loading') void askOn()
            return
        }
        const post = postNow()
        // an answer for another post decides nothing here
        if (!post || msg.focalTweetId !== post || typeof msg.text !== 'string') return
        let json: any
        try {
            json = JSON.parse(msg.text)
        } catch {
            return
        }
        const answer = readThreadAnswer(json, post)
        const v = visitFor(post)
        v.answers++
        if (answer.focal !== 'absent') v.focal = answer.focal
        if (answer.conversationId) v.conversationId = answer.conversationId
        for (const id of answer.showing) v.showing.add(id)
        const me = pageUser()
        for (const { post: p, role } of answer.posts) {
            if (p.quotedId) v.quotes.set(p.id, p.quotedId)
            // never the user's own: Twisitter watches those already
            if (p.authorId === me || v.sent.has(p.id)) continue
            v.pending.set(p.id, { post: p, role })
            const seen = v.onScreen.get(p.id)
            if (seen) ready(v, p.id, seen)
        }
        for (const [quoter, seen] of v.onScreen) ready(v, quoter, seen)
        clearTimeout(countTimer)
        countTimer = setTimeout(() => void count(), COUNT_AFTER_MS)
    }

    // A post's article showed its content: it's kept, with the post it quotes
    function ready(v: Visit, id: string, seen: number) {
        for (const which of [id, v.quotes.get(id)]) {
            const pending = which ? v.pending.get(which) : undefined
            if (!which || !pending) continue
            if (which !== id && !['quoted', 'quoted-reply'].includes(pending.role)) continue
            v.pending.delete(which)
            v.sent.add(which)
            v.outbox.push({ ...pending.post, role: pending.role, seen })
        }
        if (v.outbox.length) {
            clearTimeout(flushTimer)
            flushTimer = setTimeout(() => void flush(v), FLUSH_AFTER_MS)
        }
    }

    async function flush(v: Visit) {
        const user = pageUser()
        const conversationId = v.conversationId || v.outbox.find(c => !c.role.startsWith('quoted'))?.conversationId
        if (!on || !user || !conversationId) return
        const copies = v.outbox.splice(0)
        // a post goes with the post it quotes, in the same message
        while (copies.length) {
            let n = Math.min(MAX_PER_MESSAGE, copies.length)
            if (n < copies.length && copies[n]?.role.startsWith('quoted') && n > 1) n--
            await send({ action: 'archive-keep', post: v.post, pageUserId: user, conversationId, copies: copies.splice(0, n) })
        }
    }

    // --- on screen ---

    // An article showing its post's content: its words, or the media of a post
    // without words. One behind X's interstitial shows neither until opened.
    const showsContent = (article: Element) =>
        !!article.querySelector('[data-testid="tweetText"], [data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="card.wrapper"]')
    const inView = new Set<Element>()
    const observed = new WeakSet<Element>()
    const looked = (article: Element) => {
        const v = current()
        const id = articleTweetId(article)
        if (!v || !id || !showsContent(article)) return
        if (!v.onScreen.has(id)) v.onScreen.set(id, Date.now())
        ready(v, id, v.onScreen.get(id)!)
    }
    const io =
        typeof IntersectionObserver === 'function'
            ? new IntersectionObserver(entries => {
                  for (const e of entries) {
                      if (e.isIntersecting) {
                          inView.add(e.target)
                          if (on) looked(e.target)
                      } else inView.delete(e.target)
                  }
              })
            : null

    // --- the note ---

    async function count() {
        const v = current()
        const user = pageUser()
        if (!on || !v || !user || !v.answers || v.checking || v.results) return render()
        const r = await send({ action: 'archive-count', post: v.post, pageUserId: user, showing: [...v.showing].slice(0, MAX_SHOWING) })
        v.count = r?.ok ? Number(r.count) || 0 : 0
        render()
    }

    function render() {
        const v = current()
        if (!on || !v) return note.remove()
        // what a check found folds back into the count after ten minutes
        if (v.results && Date.now() - v.results.at >= RESULTS_MS) {
            v.results = undefined
            void count()
        }
        let view: NoteView | null = null
        if (v.checking) view = { kind: 'checking', ...v.checking }
        else if (v.results) view = { kind: 'results', items: v.results.items, more: v.results.more, ...(v.results.stop ? { stop: v.results.stop } : {}) }
        else if (v.count > 0) view = { kind: 'count', count: v.count, ...(v.again ? { again: true } : {}), ...(v.problem ? { problem: v.problem } : {}) }
        if (!view) return note.remove()
        note.show(view)
        note.place(v.post, v.focal === 'gone')
    }

    async function checkNow() {
        const v = current()
        const user = pageUser()
        if (!on || !v || !user || v.checking) return
        v.problem = undefined
        v.checking = { done: 0, total: Math.min(v.count, 10) }
        render()
        const r = await send({ action: 'archive-check', post: v.post, pageUserId: user, showing: [...v.showing].slice(0, MAX_SHOWING) })
        v.checking = undefined
        v.again = true
        if (r?.ok && Array.isArray(r.results) && r.results.length) {
            v.results = { at: Date.now(), items: r.results, more: Number(r.more) || 0, ...(r.stop ? { stop: String(r.stop) } : {}) }
            clearTimeout(foldTimer)
            foldTimer = setTimeout(() => {
                v.results = undefined
                void count()
            }, RESULTS_MS)
        } else if (r?.ok) v.count = 0
        else v.problem = CHECK_ERRORS[r?.error] || 'The check was cut off. Check again.'
        render()
        if (!v.results) void count()
    }

    function onProgress(msg: { post?: unknown; done?: unknown; total?: unknown }) {
        const v = typeof msg.post === 'string' ? visits.get(msg.post) : undefined
        if (!v?.checking || !Number.isInteger(msg.done) || !Number.isInteger(msg.total)) return
        v.checking = { done: Number(msg.done), total: Number(msg.total) }
        render()
    }

    function onChanged() {
        on = null
        void askOn().then(() => {
            for (const v of visits.values()) v.results = undefined
            void count()
        })
    }

    // --- the page as it changes ---

    let lastPost = postNow()
    let queued = false
    const pass = () => {
        queued = false
        const post = postNow()
        if (post !== lastPost) {
            lastPost = post
            render()
            void count()
        }
        if (!on) return
        for (const article of Array.from(document.querySelectorAll('article'))) {
            if (io && !observed.has(article)) {
                observed.add(article)
                io.observe(article)
            }
        }
        // an interstitial opened in view: its content shows now
        for (const article of inView) if (article.isConnected) looked(article)
        const v = current()
        if (v && (v.count > 0 || v.checking || v.results)) note.place(v.post, v.focal === 'gone')
    }
    function schedule() {
        if (queued) return
        queued = true
        requestAnimationFrame(pass)
    }
    const observer = new MutationObserver(schedule)
    const begin = () => observer.observe(document.body || document.documentElement, { childList: true, subtree: true })
    if (document.body) begin()
    else document.addEventListener('DOMContentLoaded', begin, { once: true })
    // X moves between pages without a load: the address says which post
    setInterval(() => {
        if (postNow() !== lastPost) schedule()
    }, 1000)
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void askOn(), { once: true })
    else void askOn()

    return { onAnswer, onChanged, onProgress }
}
