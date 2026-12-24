// The personal archive's note on a post's page: how many of the posts the user
// read there aren't on it now, a button to check them, and what the check
// found. It renders in a closed shadow root with its own styles, inside X's
// own cell for the post (never a cell of its own), so the page's scripts
// can't read it and X's styles don't reach it. Built with DOM calls only;
// what X or a copy says goes in as text, never as markup.

import type { Media, Counts, Role } from './archive-copy'
import type { Finding } from './archive-check'
import { agoTwo } from './describe'
import { articleTweetId } from './note'

// A post as a result shows it
export interface ShownPost {
    name: string
    screenName: string
    text: string
    media?: Media
    counts: Counts
    createdAt: number
    quotedScreenName?: string
}

// One result, as the background sends it (archive-background.ts resultView)
export interface ResultView {
    role: Role
    finding: Finding
    readAt: number
    section?: string
    post?: ShownPost
    stop?: string
}

export type NoteView =
    // replies: the direct replies among them. list: the replies under the
    // post, with more to load, read to their end, or none (the post is gone)
    | { kind: 'count'; count: number; replies: number; list: 'more' | 'ended' | 'none'; again?: boolean; problem?: string }
    | { kind: 'checking'; done: number; total: number }
    | { kind: 'results'; items: ResultView[]; more: number; stop?: string }

const STYLES = `
:host { display: block; margin: 12px 0 4px; }
.note {
    position: relative;
    padding: 10px 12px 10px 40px;
    border-radius: 16px;
    border: 1px solid rgba(29, 155, 240, 0.45);
    background: rgba(29, 155, 240, 0.06);
    color: inherit;
    font: 400 14px/19px TwitterChirp, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    overflow-wrap: anywhere;
    cursor: default;
    text-align: left;
}
.note::before {
    content: '';
    position: absolute;
    left: 12px;
    top: 10px;
    width: 18px;
    height: 18px;
    border-radius: 5px;
    background:
        linear-gradient(to bottom right, #fff 50%, transparent 0) 4px 13px / 4px 3px no-repeat,
        linear-gradient(45deg, #fff 0 calc(50% - 1px), transparent calc(50% - 1px) calc(50% + 1px), #1da1f2 calc(50% + 1px)) 3px 4px / 12px 9px no-repeat,
        #000;
}
.from {
    font: inherit;
    font-weight: 700;
    color: inherit;
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
}
.from:hover { text-decoration: underline; }
button.act {
    font: inherit;
    font-weight: 700;
    margin-left: 6px;
    padding: 2px 12px;
    border-radius: 999px;
    border: 1px solid currentColor;
    background: none;
    color: inherit;
    cursor: pointer;
}
button.act:disabled { opacity: 0.5; cursor: default; }
.item { margin-top: 9px; padding-left: 10px; border-left: 3px solid rgba(128, 128, 128, 0.4); }
.item.red { border-left-color: #d91828; }
.pill {
    display: inline-block;
    margin-right: 6px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 700;
    line-height: 18px;
    background: rgba(128, 128, 128, 0.2);
}
.pill.red { background: #d91828; color: #fff; }
.which { opacity: 0.75; }
.line, .meta, .media, .quoting, .foot { margin-top: 4px; }
.line, .meta, .media, .quoting, .foot { opacity: 0.75; }
.foot { margin-top: 9px; }
.who { margin-top: 4px; }
.who .name { font-weight: 700; }
.text { margin-top: 4px; white-space: pre-wrap; }
`

// Where a post shown in the results sat, unless it was a reply
const WHICH: Partial<Record<Role, string>> = {
    post: 'This post',
    above: 'A post above this one',
    quoted: 'Quoted in a post here',
    'quoted-reply': 'Quoted in a reply here',
}

// The pill each finding wears, and whether it's red (X or the post's author
// took it away) or grey
const PILL: Partial<Record<Finding, { text: string; red?: boolean }>> = {
    hidden: { text: "Hidden by the post's author", red: true },
    hidden_by_first: { text: "Hidden by the first post's author", red: true },
    not_listed: { text: 'Not in the list now' },
    not_in_first_pages: { text: 'Not in the first pages X lists' },
    shows: { text: 'Shows on its own page' },
}
// The order the results show their posts in: what was hidden first
const ORDER: Finding[] = ['hidden', 'hidden_by_first', 'fold', 'not_listed', 'not_in_first_pages', 'shows']
const HIDDEN: Finding[] = ['hidden', 'hidden_by_first', 'fold']

// What a finding says of one post, of several, and after "None of them" when
// it's a thing they aren't. In the order the counts of posts without words
// come in.
const LINE: Partial<Record<Finding, [one: string, several: string, none?: string]>> = {
    suspended: ['is from an account X suspended', 'are from accounts X suspended'],
    gone: ["isn't on X for you now", "aren't on X for you now", 'is on X for you now'],
    blocked_by: ['is from an account that blocks you', 'are from accounts that block you'],
    muted: ['is from an account you mute', 'are from accounts you mute'],
    blocked: ['is from an account you block', 'are from accounts you block'],
    withheld: ["is withheld in some countries, so it isn't shown here", "are withheld in some countries, so they aren't shown here"],
    unknown: ["couldn't be checked this time", "couldn't be checked this time", 'could be checked this time'],
    listed: ['is still in the list, further down', 'are still in the list, further down'],
    not_listed: ["isn't in the list now", "aren't in the list now", 'is in the list now'],
    not_in_first_pages: ["isn't in the first pages X lists", "aren't in the first pages X lists", 'is in the first pages X lists'],
    shows: ['shows on its own page', 'show on their own pages'],
}

const plural = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`
type Counted = Pick<ResultView, 'finding' | 'post'>
const howMany = (items: Counted[], ...of: Finding[]) => items.filter(r => of.includes(r.finding)).length
const allSame = (items: Counted[]) => items.every(r => r.finding === items[0].finding)

// The posts read here that aren't on the page. While X has more replies to
// load, the ones missing may only be further down, and it says no more.
export function countText({ count, replies, list }: { count: number; replies: number; list: 'more' | 'ended' | 'none' }): string {
    const others = count - replies
    const missing = (n: number) => `${plural(n, 'post')} you read here ${n === 1 ? "isn't" : "aren't"}`
    if (list === 'more' && replies)
        return others ? `${missing(others)} showing now, and ${replies} more ${replies === 1 ? "hasn't" : "haven't"} loaded yet.` : `${plural(replies, 'post')} you read here ${replies === 1 ? "hasn't" : "haven't"} loaded yet.`
    return `${missing(count)} ${list === 'ended' && !others ? 'in the list' : 'showing'} now.`
}

// The results' first line: how many are hidden, or else what the first of the
// posts shown under it is. `more`: posts the check left for later.
export function resultsText(items: Counted[], more = 0): string {
    const n = items.length
    const posts = more ? 'posts checked' : 'posts you read here'
    // "The post you read here", "2 of the 5 posts you read here", "Both", "All 5"
    const ofThem = (k: number) => (n === 1 ? 'The post you read here' : `${k < n ? `${k} of the ${n}` : n === 2 ? 'Both' : `All ${n}`} ${posts}`)
    const noneOf = n === 2 ? `Neither of the ${posts}` : `None of the ${n} ${posts}`
    const hidden = howMany(items, ...HIDDEN)
    const dropped = howMany(items, 'not_listed')
    if (hidden) return `${ofThem(hidden)} ${hidden === 1 ? 'is' : 'are'} hidden now${dropped ? `, and ${dropped} ${dropped === 1 ? "isn't" : "aren't"} in the list` : ''}.`
    const line = LINE[items[0].finding]
    if (n > 1 && allSame(items) && line?.[2]) return `${noneOf} ${line[2]}.`
    const what = allSame(items) ? items[0].finding : ORDER.find(f => howMany(items, f))
    const k = what ? howMany(items, what) : 0
    return what && LINE[what] ? `${ofThem(k)} ${LINE[what]![k === 1 ? 0 : 1]}.` : `${noneOf} was found hidden by the post's author or behind "Show probable spam".`
}

// What came of the posts whose words don't show, in one line; '' when the
// first line said it
export function othersText(items: Counted[]): string {
    if (allSame(items)) return ''
    const plain = items.filter(r => !r.post)
    const kinds = (Object.keys(LINE) as Finding[]).map(f => [f, howMany(plain, f)] as const).filter(([, n]) => n)
    return kinds
        .map(([f, n]) => {
            // the last of them, once everything else has been said
            const last = f === 'listed' && n < items.length
            return `${last ? (n === 1 ? 'The other one' : `The other ${n}`) : n} ${LINE[f]![n === 1 ? 0 : 1]}.`
        })
        .join(' ')
}

// Why a check stopped before its end
const STOPS: Record<string, string> = {
    read_limit: 'Twisitter keeps under a set number of reads per 15 minutes, so it stopped there. Check again later for the rest.',
    click_limit: 'One click reads only so much, so it stopped there. Check again later for the rest.',
    rate_limited: 'X asked for a pause. Check again later.',
    signed_out: 'X stopped taking your sign-in.',
    // a page teaches Twisitter the requests it makes (inject.ts, learnOp): the
    // post's as it loads, the other only when its hidden replies are opened
    stale_client: 'X changed its web app. Reload this page, open "View hidden replies" in the post\'s three-dot menu, then come back and check again.',
    connecting: 'A second account began signing in.',
    account_changed: 'The account signed in changed.',
    other_account: 'x.com here is signed in to your second account now.',
    turned_off: 'Keeping copies was turned off.',
    failing: "X's answers kept failing. Check again later.",
}
export const stopText = (why: string | undefined) => (why ? STOPS[why] || "The check couldn't finish. Check again later." : '')

const COUNT_WORDS: Array<[keyof Counts, string, string?]> = [
    ['replies', 'reply', 'replies'],
    ['reposts', 'repost'],
    ['quotes', 'quote'],
    ['likes', 'like'],
    ['bookmarks', 'bookmark'],
    ['views', 'view'],
]
const countsText = (c: Counts) =>
    COUNT_WORDS.filter(([k]) => (c[k] || 0) > 0)
        .map(([k, one, many]) => plural(c[k]!, one, many))
        .join(' · ')
const mediaText = (m?: Media) =>
    m
        ? [m.photos && plural(m.photos, 'photo'), m.videos && plural(m.videos, 'video'), m.gifs && plural(m.gifs, 'GIF'), m.poll && 'a poll'].filter(Boolean).join(' · ')
        : ''
const dateText = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const fullTime = (t: number) => new Date(t).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...kids: Array<Node | string | false | null | undefined>): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    for (const kid of kids) if (kid) node.append(kid)
    return node
}

export interface NoteActions {
    // a person clicked "Check them" or "Check again"
    check: () => void
    // a person clicked "Twisitter note"
    open: () => void
}

export class ArchiveNote {
    readonly host: HTMLElement
    private readonly root: ShadowRoot
    private readonly box: HTMLElement
    private key = ''

    constructor(private readonly actions: NoteActions) {
        this.host = document.createElement('div')
        this.host.className = 'twisitter-archive-note'
        this.root = this.host.attachShadow({ mode: 'closed' })
        // the page's style rules don't reach a closed root; X's page rules on
        // inline styles don't reach a constructed sheet
        let styled = false
        try {
            const sheet = new CSSStyleSheet()
            sheet.replaceSync(STYLES)
            this.root.adoptedStyleSheets = [sheet]
            styled = true
        } catch {
            /* an older browser: a style element */
        }
        if (!styled) {
            const style = document.createElement('style')
            style.textContent = STYLES
            this.root.append(style)
        }
        this.box = element('div', 'note')
        this.root.append(this.box)
        // a click in the note shouldn't open the post
        this.host.addEventListener('click', e => e.stopPropagation())
    }

    private head(...rest: Array<Node | string | false | null | undefined>) {
        const from = element('button', 'from', 'Twisitter note')
        from.type = 'button'
        from.addEventListener('click', e => {
            if (e.isTrusted) this.actions.open()
        })
        return element('div', 'head', from, ...rest)
    }

    private button(text: string, disabled = false) {
        const b = element('button', 'act', text)
        b.type = 'button'
        b.disabled = disabled
        b.addEventListener('click', e => {
            // only a person's click: a page script can't start reads
            if (e.isTrusted && !b.disabled) this.actions.check()
        })
        return b
    }

    private postParts(p: ShownPost): HTMLElement[] {
        const when = element('span', '', dateText(p.createdAt))
        when.title = fullTime(p.createdAt)
        const counts = countsText(p.counts)
        const media = mediaText(p.media)
        return [
            element('div', 'who', element('span', 'name', p.name || p.screenName), ` @${p.screenName}`),
            element('div', 'meta', when, counts ? ` · ${counts}` : ''),
            ...(p.text ? [element('div', 'text', p.text)] : []),
            ...(media ? [element('div', 'media', media)] : []),
            ...(p.quotedScreenName ? [element('div', 'quoting', `Quoting @${p.quotedScreenName}`)] : []),
        ]
    }

    // A post the check found somewhere else than in the list, in X's words now
    private item(r: ResultView & { post: ShownPost }, now: number): HTMLElement {
        const pill = r.finding === 'fold' ? { text: r.section || 'Probable spam' } : PILL[r.finding] || { text: 'Not showing here' }
        const which = WHICH[r.role]
        return element(
            'div',
            `item${pill.red ? ' red' : ''}`,
            element('div', '', element('span', `pill${pill.red ? ' red' : ''}`, pill.text), which && element('span', 'which', which)),
            ...this.postParts(r.post),
            element('div', 'line', `You read it here ${agoTwo(r.readAt, now)}. ${r.post.text ? 'These are its words on X now.' : 'This is how X shows it now.'}`),
        )
    }

    // Draws what the note says now; the same view isn't drawn twice
    show(view: NoteView, now = Date.now()) {
        const key = JSON.stringify(view)
        if (key === this.key) return
        this.key = key
        const kids: HTMLElement[] = []
        if (view.kind === 'count') {
            kids.push(this.head(': ', countText(view), this.button(view.again ? 'Check again' : 'Check them')))
            if (view.problem) kids.push(element('div', 'foot', view.problem))
        } else if (view.kind === 'checking') {
            kids.push(this.head(': ', `Checking ${Math.min(view.done + 1, view.total)} of ${view.total}…`))
        } else {
            kids.push(this.head(': ', resultsText(view.items, view.more)))
            const withWords = view.items.filter((r): r is ResultView & { post: ShownPost } => !!r.post)
            for (const r of withWords.sort((a, b) => ORDER.indexOf(a.finding) - ORDER.indexOf(b.finding))) kids.push(this.item(r, now))
            const foot = [
                othersText(view.items),
                view.more ? `${plural(view.more, 'more post')} you read here ${view.more === 1 ? "wasn't" : "weren't"} checked this time.` : '',
                stopText(view.stop),
            ]
                .filter(Boolean)
                .join(' ')
            if (foot) kids.push(element('div', 'foot', foot))
        }
        this.box.replaceChildren(...kids)
    }

    // Puts the note under the post's own text, inside its cell; when the post
    // itself is gone, at the top of the conversation, inside the first cell.
    // False when neither is on the page.
    place(post: string, postGone: boolean): boolean {
        const article = Array.from(document.querySelectorAll('article')).find(a => articleTweetId(a) === post)
        if (article) {
            if (this.host.isConnected && article.contains(this.host)) return true
            const text = article.querySelector('[data-testid="tweetText"]')
            if (text?.parentElement) text.parentElement.insertBefore(this.host, text.nextSibling)
            else article.appendChild(this.host)
            return true
        }
        if (!postGone) {
            this.host.remove()
            return false
        }
        const cell = topCell()
        if (!cell) {
            this.host.remove()
            return false
        }
        if (this.host.parentElement !== cell) cell.prepend(this.host)
        return true
    }

    remove() {
        this.host.remove()
        this.key = ''
    }
}

// The conversation's first cell on the page: X's list keeps its cells in
// order, each moved into place, the top one at 0
function topCell(): HTMLElement | null {
    const cells = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="primaryColumn"] [data-testid="cellInnerDiv"]'))
    if (!cells.length) return null
    const placed = cells.filter(c => c.style.transform)
    if (!placed.length) return cells[0]
    return placed.find(c => /translateY\(0(px)?\)/.test(c.style.transform)) || null
}
