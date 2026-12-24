// The popup (also opened as a page after a sign-in and from notifications).
// Plain DOM: it asks the background for everything and redraws. What it says
// about what it knows is in popup-words.ts.
//
// Chrome cuts a popup off at 600 px, so what it's opened for comes first (the
// step that's missing, the hidden replies) and what's rarely needed folds away.

import api from './api'
import { HIDDEN_STATES, isFinding, type ReplyState } from './check'
import { ago, explainOther, stateLabel } from './describe'
import {
    accountStopText,
    evidence,
    hiddenSince,
    inShort,
    isMine,
    lastCheck,
    linkText,
    listTitle,
    oneText,
    pauseText,
    problemText,
    restText,
    roundText,
    tallyOf,
    type Known,
} from './popup-words'
import { askThenReport, reportProblem } from './report-button'
import { KEYS, type Tracked } from './store'
import { profileFromUrl, tweetUrl } from './x-api'

// An account check, as the background gives it for the tab (account-check.ts)
type AccountView = {
    seen: { userId: string; screenName: string; count: number; at: number; relationKnown: boolean } | null
    plan: { reader: 'user' | 'second'; viewer: string; follows?: boolean; refuse?: string } | null
    run: { reader: string; viewer: string; total: number; done: number; findings: number; updatedAt: number; state: 'running' | 'done' | 'stopped'; stop?: string } | null
    results: Array<{
        id: string
        parentId: string
        createdAt?: number
        state: ReplyState
        at: number
        viewer: string
        follows?: boolean
        section?: string
        graduated?: boolean
        detail: string
        lastTry?: { at: number; detail: string }
    }>
    max: number
}

type State = Known & {
    version: string
    dev: boolean
    // step 1's x.com tab, while the account isn't known (setup.ts)
    setup: { state: 'opening' | 'signed_out' | 'signing_in'; at: number } | null
    second: { screenName: string; userId: string; connectedAt: number; graduated?: boolean } | null
    connecting: boolean
    connectResult: { ok: boolean; error?: string; warning?: string; t: number } | null
    account: AccountView | null
    // the personal archive (archive-background.ts)
    archive: { on: boolean; days: number; usage: { copies: number; bytes: number } | null } | null
}

const ask = (action: string, extra: Record<string, unknown> = {}): Promise<any> =>
    api.runtime.sendMessage({ action, ...extra }).catch((e: unknown) => ({ ok: false, error: String(e) }))

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Array<Node | string | null | false | undefined>) {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue
        if (k === 'class') node.className = String(v)
        else if (k === 'text') node.textContent = String(v)
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v)
        else node.setAttribute(k, String(v))
    }
    for (const kid of kids) if (kid) node.append(kid)
    return node
}

// One state as a tally's words
const TALLY: Record<ReplyState, string> = {
    listed: 'shown under the post',
    probable_spam: 'behind "Show probable spam"',
    hidden_by_author: "hidden by the post's author",
    missing: 'missing from the thread',
    deleted: 'deleted',
    unavailable: 'unavailable',
    parent_unavailable: "on a post that can't be seen",
    unknown: "couldn't say",
}

// The x.com profile the toolbar popup was opened over, for its account check.
// Opened as a page, the popup has none, unless it's named (?tab=<id>, as the
// end-to-end tests do).
let target: { tabId: number; screenName: string } | null = null
const asPage = !!location.hash || window.innerWidth > 500
const targetReady = (async () => {
    try {
        const named = new URLSearchParams(location.search).get('tab')
        const tab = named && /^\d{1,10}$/.test(named) ? await api.tabs.get(Number(named)) : asPage ? undefined : (await api.tabs.query({ active: true, currentWindow: true }))[0]
        const screenName = profileFromUrl(tab?.url)
        if (tab?.id != null && screenName) target = { tabId: tab.id, screenName }
    } catch {
        /* no tab to look at */
    }
})()

// Whether this popup is over a private window, where the archive keeps nothing
let privateWindow = false
const windowReady = (async () => {
    try {
        const here = asPage ? await api.tabs.getCurrent() : (await api.tabs.query({ active: true, currentWindow: true }))[0]
        privateWindow = !!here?.incognito || !!(api.extension as any)?.inIncognitoContext
    } catch {
        /* no tab to look at */
    }
})()

// "I've signed in" found no X session yet: the sign-in notice asks before
// loading the page anyway
let confirmLoad = false
// "Clear saved copies" asks first
let confirmClear = false

let busy = ''
// what the last button did, in words, shown where it was pressed: at the top,
// under the link box, under the account check's button, or under a reply (its id)
const TOP = 'top'
const LINK = 'link'
const ACCOUNT = 'account'
interface Words {
    text: string
    bad?: boolean
}
let answer: (Words & { at: string }) | null = null
let devOutput = ''
// what's typed in each field, by the field's id, kept across redraws
const drafts: Record<string, string> = {}
const LINK_ID = 'reply-link'
const PROBE_ID = 'probe-post'

// One redraw at a time, so an older state never lands after a newer one
let drawing: Promise<void> = Promise.resolve()
const redraw = (): Promise<void> => (drawing = drawing.then(render, render))
const getState = (): Promise<State> => ask('get-state', target ? { tabId: target.tabId } : {})

// A text field that keeps what's typed when the popup redraws. The draft goes
// in the value property, not the attribute, so a part of the popup that's
// otherwise the same still matches the one on screen (see render).
function field(id: string, props: Record<string, any>): HTMLInputElement {
    const input = el('input', {
        ...props,
        id,
        oninput: () => {
            drafts[id] = input.value
        },
    }) as HTMLInputElement
    input.value = drafts[id] || ''
    return input
}

// A part folded away under its summary. The folds that are open stay so
// across redraws: render() reads them from the page first.
const openFolds = new Set<string>()
const fold = (key: string, summary: string, ...kids: Array<Node | string | null | false | undefined>) =>
    el('details', { 'data-fold': key, open: openFolds.has(key) ? '' : undefined }, el('summary', { text: summary, 'data-key': `fold:${key}` }), ...kids)

// The control someone is on, to give the focus back when it's redrawn: by its
// id or its data-key
const findAgain = (was: HTMLElement): HTMLElement | null =>
    was.id ? document.getElementById(was.id) : was.dataset.key ? document.querySelector<HTMLElement>(`[data-key="${was.dataset.key}"]`) : null

const failed =
    (about: 'sign-in' | 'link' | 'account') =>
    (r: any, s: State): Words | null =>
        r && r.ok === false ? { text: problemText(r.error, about, s), bad: true } : null

// Does what a button asks for, then says how it went: `say` puts its answer in
// words, by the state after it
async function act(name: string, run: () => Promise<any>, say: (r: any, s: State) => Words | null = failed('sign-in'), at: string = TOP) {
    const pressed = document.activeElement instanceof HTMLElement ? document.activeElement : null
    busy = name
    answer = null
    await redraw()
    try {
        const r = await run()
        const s = await getState()
        const words = s?.tracked && say(r, s)
        if (words && words.text) answer = { ...words, at }
    } finally {
        busy = ''
        await redraw()
        // its button was off meanwhile, which drops the focus
        if (pressed && document.activeElement === document.body) findAgain(pressed)?.focus({ preventScroll: true })
    }
}

// how long step 1 waits on the tab it opened before offering more
const OPENING_MS = 15000

// Step 1, until Twisitter knows the user's own account: x.com opens in a
// background tab and says who's signed in, while this page stays in front.
// Signed out, X sends that tab to its front page, and this asks the user to
// sign in there (setup.ts).
function signInStep(s: State): HTMLElement {
    const inTab = document.body.classList.contains('tab')
    const go = (text: string, action: string, primary = true) =>
        el('button', { class: primary ? 'primary' : undefined, text, disabled: busy ? 'disabled' : undefined, 'data-key': action, onclick: () => act(action, () => ask(action)) })
    const say = (text: string, ...buttons: HTMLElement[]) => el('div', {}, el('div', { class: 'small muted', text }), el('div', { class: 'actions' }, ...buttons))
    const setup = s.setup
    // signing in now: the button only brings X's tab forward, where the user is in X's login
    if (setup?.state === 'signing_in')
        return say(`Finish signing in on x.com, in the tab Twisitter opened${inTab ? '. Twisitter brings you back here after' : ''}.`, go('Go to the sign-in tab', 'sign-in-x'))
    if (setup && setup.state !== 'opening')
        return say(`You're not signed in to X in this browser. Sign in on x.com${inTab ? ', and Twisitter brings you back here' : ''}.`, go('Sign in on x.com', 'sign-in-x'))
    if (setup && Date.now() - setup.at < OPENING_MS)
        return say("Opening x.com in a background tab to see who's signed in…", el('button', { class: 'primary', text: 'Opening x.com…', disabled: 'disabled' }))
    if (setup) return say("x.com hasn't said who's signed in. If you're not signed in there, sign in.", go('Sign in on x.com', 'sign-in-x'), go('Open x.com again', 'open-x', false))
    return say("Twisitter opens x.com in a background tab and sees who's signed in.", go('Open x.com', 'open-x'))
}

// A second account's sign-in is open. "I've signed in" finds X's session and
// moves on; without one, it asks first, as a page load would lose the user's
// place on X's login page.
function signingIn(): HTMLElement {
    const signedIn = confirmLoad
        ? el('button', { class: 'primary', text: 'Load it anyway', 'data-key': 'signed-in', onclick: () => act('signed-in', () => ask('connect-signed-in', { anyway: true })) })
        : el('button', {
              class: 'primary',
              text: "I've signed in",
              'data-key': 'signed-in',
              onclick: () =>
                  act('signed-in', async () => {
                      const r = await ask('connect-signed-in')
                      if (r?.error !== 'no_session_yet') return r
                      confirmLoad = true
                      return { ok: true }
                  }),
          })
    return el(
        'div',
        { class: 'notice' },
        el('div', {
            text: confirmLoad
                ? "Twisitter doesn't see a finished sign-in yet. If X already shows your second account, load its page anyway. If not, finish signing in on X's page first, with the code too if X sends one."
                : "Sign in to your second X account on X's login page. Twisitter moves on by itself once you're signed in, and your own login comes back.",
        }),
        el('div', { class: 'actions' }, signedIn, el('button', { text: 'Cancel sign-in', onclick: () => act('cancel', () => ask('connect-cancel')) })),
    )
}

const connectButton = (text: string, off: boolean) =>
    el('button', { class: off ? undefined : 'primary', text, disabled: off || busy ? 'disabled' : undefined, 'data-key': 'connect', onclick: () => act('connect', () => ask('connect-start')) })

// The two steps, each with its own button: the welcome page, and the popup
// until they're done
function stepsList(s: State): HTMLElement {
    const step = (n: number, done: boolean, title: string, ...body: Array<Node | false>) =>
        el('li', { class: done ? 'done' : '' }, el('b', { role: 'img', 'aria-label': done ? 'Done' : `Step ${n}`, text: done ? '✓' : String(n) }), el('div', {}, el('strong', { text: title }), ...body))
    return el(
        'ol',
        { class: 'steps' },
        step(1, !!s.me, s.me ? `You are @${s.me.screenName}` : 'Show Twisitter who you are', !s.me && signInStep(s)),
        s.second
            ? step(2, true, `Checks run as @${s.second.screenName}`)
            : s.connecting
              ? step(2, false, 'Connect a second X account', signingIn())
              : step(
                    2,
                    false,
                    'Connect a second X account',
                    el('div', {
                        class: 'small muted',
                        text: "Twisitter looks at your replies as that account, to see what others see. You sign in on X's own login page, and your own login comes back right after.",
                    }),
                    el('div', { class: 'actions' }, connectButton('Connect a second account', !s.me), !s.me && el('span', { class: 'small muted', text: 'After step 1' })),
                ),
    )
}

// What's missing with no second account, and what works all the same
const NOT_KNOWN = "Without a second account, Twisitter can't tell which of your replies are hidden."
const STILL_WORKS = "Two things still work: checking someone else's replies, from their profile, and keeping copies."

// overProfile: the account check above already shows what still works
function stepsSection(s: State, overProfile: boolean) {
    const waiting = s.me ? s.tracked.filter(t => !t.last).length : 0
    const before = s.tracked.length > waiting
    return el(
        'section',
        {},
        el('h2', { text: !s.me && !s.second ? 'Two steps to start' : 'One step left' }),
        stepsList(s),
        !s.second && waiting > 0 && el('p', { class: 'small', text: `${waiting} of your replies ${waiting === 1 ? 'is' : 'are'} waiting for a second account.` }),
        !s.second &&
            !s.connecting &&
            el('p', {
                class: 'small muted',
                // a second account disconnected since leaves its results
                text: before ? 'Nothing new is checked without a second account. The results below are from earlier checks.' : overProfile ? NOT_KNOWN : `${NOT_KNOWN} ${STILL_WORKS}`,
            }),
    )
}

// What the last button did, a sign-in that's open or just ended, and what
// keeps checks from running, with when they go on
function noticesSection(s: State, welcome: boolean) {
    const notes: HTMLElement[] = []
    const say = (text: string, look = '', ...more: HTMLElement[]) => notes.push(el('div', { class: `notice small ${look}` }, el('div', { text }), ...more))
    if (answer?.at === TOP) notes.push(el('div', { class: `notice small ${answer.bad ? 'bad' : ''}`, role: 'status', text: answer.text }))
    const second = s.second && `@${s.second.screenName}`
    // connecting again: with no second account yet, step 2 says this
    if (s.connecting && second) notes.push(signingIn())
    const result = !s.connecting && s.connectResult && Date.now() - s.connectResult.t < 10 * 60 * 1000 ? s.connectResult : null
    if (result && !result.ok) say(problemText(result.error, 'sign-in', s), result.error === 'cancelled' ? '' : 'bad')
    else if (result && !welcome) say('Second account connected.', 'good')
    // the user's own login didn't come back after the sign-in (connect.ts)
    if (result?.warning === 'own_login_lost') say("Your own X login didn't come back after that sign-in. Sign in to x.com again.", 'bad')
    if (second && !s.connecting) {
        if (s.secondStatus?.state === 'signed_out')
            say(`X no longer accepts ${second}'s sign-in, so nothing is checked. Connect it again.`, 'bad', el('div', { class: 'actions' }, connectButton('Connect again', false)))
        else if (s.secondStatus?.state === 'rate_limited') say(pauseText(s.secondStatus.until), 'warn')
    }
    if (s.me && s.userStatus?.state === 'signed_out') say("X stopped taking your own sign-in. Sign in on x.com again, so Twisitter finds the replies you post from X's apps.", 'bad')
    if (s.me && s.userStatus?.state === 'other_account')
        say(`x.com in this browser is signed in as ${s.userStatus.detail || 'your second account'} now. Checks that need your own view wait until it's @${s.me.screenName} again.`, 'warn')
    return notes.length ? el('section', { class: 'notices' }, ...notes) : null
}

// Whether a check can run now: a pause, or a sign-in X stopped taking, says so
// in its notice instead
const canCheck = (s: State) => !!s.me && !!s.second && !s.connecting && !s.secondStatus
// Whether checks go on by themselves: now, or once a pause or a sign-in ends
const goesOn = (s: State) => !!s.me && !!s.second && s.secondStatus?.state !== 'signed_out'

function headerPart(s: State) {
    const at = lastCheck(s.tracked)
    return el(
        'header',
        {},
        el('h1', { text: 'Twisitter' }),
        el(
            'div',
            { class: 'checked' },
            at > 0 && el('span', { class: 'small muted', text: `Last check ${ago(at)}` }),
            canCheck(s) &&
                el('button', {
                    text: busy === 'check' ? 'Checking…' : 'Check now',
                    disabled: busy ? 'disabled' : undefined,
                    'data-key': 'check',
                    onclick: () => act('check', () => ask('check-now'), (r, now) => failed('sign-in')(r, now) || { text: roundText(r, now) }),
                }),
        ),
    )
}

// A reply named by its link, with the answer under the box
function linkSection(s: State) {
    const input = field(LINK_ID, { type: 'url', placeholder: 'Link to a reply on x.com', 'aria-label': 'Link to a reply' })
    const add = async (url: string) => {
        const r = await ask('add-link', { url })
        // a link that went in leaves the field for the next one, unless the
        // next one was typed meanwhile (the part is redrawn, as busy changed)
        if (r?.ok && (drafts[LINK_ID] || '').trim() === url) delete drafts[LINK_ID]
        return r
    }
    return el(
        'section',
        {},
        el(
            'form',
            {
                class: 'row',
                onsubmit: (e: Event) => {
                    e.preventDefault()
                    const url = input.value.trim()
                    if (url) act('add', () => add(url), (r, now) => failed('link')(r, now) || { text: linkText(r, now) }, LINK)
                },
            },
            input,
            // reads as the user wait while a second account signs in
            el('button', { type: 'submit', text: busy === 'add' ? 'Checking…' : 'Check reply', disabled: busy || s.connecting ? 'disabled' : undefined, 'data-key': 'add' }),
        ),
        answerUnder(LINK),
    )
}

const answerUnder = (at: string) => answer?.at === at && el('p', { class: `small answer ${answer.bad ? 'bad' : ''}`, role: 'status', text: answer.text })

// The two accounts, in one line
function whoSection(s: State) {
    const second = `@${s.second!.screenName}`
    return el(
        'section',
        {},
        fold(
            'who',
            `You are @${s.me!.screenName}. Checks run as ${second}`,
            el('div', { class: 'small muted', text: `Checks read your replies as ${second}, to see what others see.` }),
            el('div', { class: 'actions' }, el('button', { text: `Disconnect ${second}`, disabled: busy ? 'disabled' : undefined, onclick: () => act('disconnect', () => ask('disconnect')) })),
        ),
        s.second!.graduated === false &&
            el('div', {
                class: 'notice small',
                text: `When it signed in, X was holding ${second} back until it's sure a person runs it ("Unlock more on X"), so what it sees may differ from what most people see.`,
            }),
    )
}

// The account check for the profile the popup was opened over: another
// account's replies, the newest the user scrolled past on its Replies tab, as
// someone outside it sees them (account-check.ts)
function othersSection(s: State) {
    const a = s.account
    if (!target || !a) return null
    const { tabId, screenName: name } = target
    // the user's own profile: those replies are watched already
    if (s.me && s.me.screenName.toLowerCase() === name.toLowerCase()) return null
    const head = el('div', {}, el('strong', { text: `@${name}'s replies` }))
    const seen = a.seen && a.seen.screenName.toLowerCase() === name.toLowerCase() ? a.seen : null
    if (!seen)
        return el(
            'section',
            {},
            head,
            el('div', { class: 'small', text: `Check whether X hides @${name}'s replies from people who don't follow them. Open the Replies tab, and scroll as far as you want checked.` }),
            el(
                'div',
                { class: 'actions' },
                el('button', {
                    class: 'primary',
                    text: 'Open Replies tab',
                    disabled: busy ? 'disabled' : undefined,
                    onclick: () => act('open-tab', () => ask('open-replies-tab', { tabId, screenName: name }), failed('account'), ACCOUNT),
                }),
            ),
            answerUnder(ACCOUNT),
        )
    const { plan, run } = a
    const running = run?.state === 'running'
    const who = !plan || plan.refuse
        ? ''
        : plan.reader === 'second'
          ? `You follow, mute or block @${name}, so this reads as ${plan.viewer} instead.`
          : plan.follows
            ? `You follow @${name}, and X may show followers replies it hides from others. Connect a second account for an outsider's view.`
            : seen.relationKnown
              ? `Reads as ${plan.viewer}, who doesn't follow @${name}, like anyone else browsing.`
              : `Reads as ${plan.viewer}. X's page didn't say whether you follow @${name}.`
    const status = !run
        ? ''
        : running
          ? ''
          : run.state === 'done'
            ? `Checked ${run.total} ${run.total === 1 ? 'reply' : 'replies'} ${ago(run.updatedAt)} as ${run.viewer}.`
            : `Stopped after ${run.done} of ${run.total}: ${accountStopText(run.stop, run.reader, s)}`
    // how the checked replies came out, then the ones X hides
    const tally = new Map<string, number>()
    for (const r of a.results) {
        const words = r.state === 'probable_spam' ? `behind "Show ${(r.section || 'probable spam').toLowerCase()}"` : TALLY[r.state]
        tally.set(words, (tally.get(words) || 0) + 1)
    }
    const hidden = a.results.filter(r => HIDDEN_STATES.has(r.state))
    return el(
        'section',
        {},
        head,
        el('div', {
            class: 'small',
            text: `${seen.count} ${seen.count === 1 ? 'reply' : 'replies'} to other accounts on the Replies tab so far${seen.count > a.max ? `; a check covers the newest ${a.max}` : ''}. Scrolling further adds more.`,
        }),
        who && el('div', { class: 'small muted', text: who }),
        plan?.refuse && el('div', { class: 'notice bad small', text: problemText(plan.refuse, 'account', s) }),
        el(
            'div',
            { class: 'actions' },
            el('button', {
                class: 'primary',
                text: running ? `Checking ${run!.done} of ${run!.total}…` : `Check @${name}'s replies`,
                disabled: running || busy || s.connecting || !!plan?.refuse || !seen.count ? 'disabled' : undefined,
                onclick: () => act('account', () => ask('check-account', { tabId }), failed('account'), ACCOUNT),
            }),
        ),
        answerUnder(ACCOUNT),
        status && el('div', { class: 'small muted', text: status }),
        tally.size > 0 &&
            el('div', { class: 'small', text: `Of ${a.results.length} checked: ${[...tally].map(([words, n]) => `${n} ${words}`).join(', ')}.` }),
        hidden.length > 0 &&
            el(
                'ul',
                { class: 'replies' },
                ...hidden.map(r =>
                    el(
                        'li',
                        { class: 'reply' },
                        el(
                            'div',
                            { class: 'row' },
                            el('span', { class: `badge ${r.state === 'hidden_by_author' ? 'author' : 'finding'}`, text: stateLabel(r.state, r.section) }),
                            el('span', { class: 'small muted', text: r.createdAt ? ago(r.createdAt) : '' }),
                        ),
                        el(
                            'div',
                            { class: 'why small' },
                            explainOther(r.state, r.viewer, { section: r.section, follows: r.follows, graduated: r.graduated }) + ' ',
                            el('span', { class: 'muted', text: `Checked ${ago(r.at)} as ${r.viewer}.` }),
                        ),
                        r.lastTry && el('div', { class: 'small muted', text: `Checked again ${ago(r.lastTry.at)}, but that check couldn't say (${r.lastTry.detail}).` }),
                        el(
                            'div',
                            { class: 'actions small' },
                            el('a', { href: tweetUrl(r.id, name), target: '_blank', text: 'Open the reply' }),
                            el('a', { href: tweetUrl(r.parentId), target: '_blank', class: 'muted', text: 'Post it replies to' }),
                        ),
                    ),
                ),
            ),
    )
}

const badgeClass = (t: Tracked) => (!t.last ? '' : t.last.state === 'hidden_by_author' ? 'author' : isFinding(t.last) ? 'finding' : t.last.state === 'listed' ? 'ok' : '')

// One reply: what its check found, in a sentence, with the rest of what the
// check saw folded under it
function replyItem(t: Tracked, s: State) {
    const mine = isMine(t, s.me)
    const short = inShort(t, mine, goesOn(s))
    const how = evidence(t, mine)
    const age = [mine ? '' : t.screenName && `@${t.screenName}`, t.createdAt && ago(t.createdAt)].filter(Boolean).join(' · ')
    return el(
        'li',
        { class: 'reply' },
        el(
            'div',
            { class: 'row' },
            el('span', { class: `badge ${badgeClass(t)}`, text: t.last ? stateLabel(t.last.state, t.last.section) : 'Waiting for its first check' }),
            el('span', { class: 'small muted', text: age }),
        ),
        el('div', { class: 'text' }, el('a', { href: tweetUrl(t.id, t.screenName), target: '_blank', text: t.text || `Reply ${t.id}` })),
        short && el('div', { class: 'why', text: short }),
        el(
            'div',
            { class: 'foot' },
            how && fold(`how:${t.id}`, 'How it was checked', el('div', { class: 'small muted' }, `${how} `, el('a', { href: tweetUrl(t.parentId), target: '_blank', text: 'The post it replies to' }))),
            el(
                'div',
                { class: 'actions small' },
                el('a', { href: tweetUrl(t.id, t.screenName), target: '_blank', text: 'Open' }),
                canCheck(s) &&
                    el('button', {
                        class: 'link',
                        text: busy === `one:${t.id}` ? 'Checking…' : t.last ? 'Check again' : 'Check it now',
                        disabled: busy ? 'disabled' : undefined,
                        'data-key': `again:${t.id}`,
                        onclick: () => act(`one:${t.id}`, () => ask('check-one', { id: t.id }), (r, now) => failed('sign-in')(r, now) || { text: oneText(r, now) }, t.id),
                    }),
                el('button', { class: 'link', text: 'Forget', disabled: busy ? 'disabled' : undefined, onclick: () => act('forget', () => ask('forget', { id: t.id })) }),
            ),
        ),
        answerUnder(t.id),
    )
}

// The hidden replies, the newest found first, and the others, newest first
const FINDINGS_SHOWN = 3
const REST_SHOWN = 60
function sortReplies(s: State) {
    const hidden = (t: Tracked) => !!t.last && isFinding(t.last)
    return { findings: s.tracked.filter(hidden).sort((a, b) => hiddenSince(b) - hiddenSince(a)), rest: s.tracked.filter(t => !hidden(t)) }
}

// What the watched replies come to. A few hidden ones show in full; any more,
// and the replies that aren't hidden, fold away.
function repliesSection(s: State) {
    const { findings, rest } = sortReplies(s)
    const tally = tallyOf(s.tracked)
    const mine = s.tracked.every(t => isMine(t, s.me))
    const list = (some: Tracked[]) => el('ul', { class: 'replies' }, ...some.map(t => replyItem(t, s)))
    const more = findings.slice(FINDINGS_SHOWN)
    return el(
        'section',
        {},
        el('h2', { text: listTitle(tally, mine) }),
        // what comes next, while checks can run. Check now reads the user's own
        // Replies tab, which needs their sign-in.
        canCheck(s) && !tally.total && el('div', { class: 'small muted', text: `${s.userStatus ? '' : 'Press Check now to find your recent ones. '}New ones get their first check a few minutes after you post them.` }),
        canCheck(s) && tally.total > 0 && tally.waiting === tally.total && el('div', { class: 'small muted', text: 'Checks run by themselves, one every 5 minutes.' }),
        findings.length > 0 && list(findings.slice(0, FINDINGS_SHOWN)),
        more.length > 0 && fold('more', `${more.length} more ${more.length === 1 ? 'is' : 'are'} hidden`, list(more)),
        rest.length > 0 &&
            fold('rest', restText(tally, mine), list(rest.slice(0, REST_SHOWN)), rest.length > REST_SHOWN && el('div', { class: 'small muted', text: `These are the newest ${REST_SHOWN} of ${rest.length}.` })),
    )
}

// Where the last answer shows: under its reply when that's in view, else at
// the top (a reply just found shown to others moves into the closed fold)
function answerPlace(s: State): string {
    if (!answer || answer.at === TOP || answer.at === LINK || answer.at === ACCOUNT) return answer?.at || TOP
    const { findings, rest } = sortReplies(s)
    const inView = [...(openFolds.has('more') ? findings : findings.slice(0, FINDINGS_SHOWN)), ...(openFolds.has('rest') ? rest.slice(0, REST_SHOWN) : [])]
    return inView.some(t => t.id === answer!.at) ? answer.at : TOP
}

// "12,345 copies, about 9 MB"
const usageLine = (u: { copies: number; bytes: number } | null) => {
    if (!u) return "Its storage can't be read right now."
    if (!u.copies) return 'No copies kept yet.'
    const size = u.bytes < 1048576 ? `${Math.max(1, Math.round(u.bytes / 1024))} KB` : `${(u.bytes / 1048576).toFixed(u.bytes < 10 * 1048576 ? 1 : 0)} MB`
    return `${u.copies.toLocaleString('en-US')} cop${u.copies === 1 ? 'y' : 'ies'}, about ${size}`
}
const ARCHIVE_TEXT =
    "A copy holds a post's words, who posted it, its counts and when, never pictures or videos. Each goes after the days you pick. " +
    `"Check them", in the note on a post's page, reads that post's reply lists, and the missing posts' own pages, on X as you. ` +
    `Clearing the browser's history doesn't remove copies; "Clear saved copies" does. ` +
    'A nearly full disk may make the browser remove them. Private windows keep none.'

// The personal archive: off until the user turns it on. Over a profile, where
// the account check comes first, all of it folds away.
function archiveSection(s: State, folded: boolean) {
    const a = s.archive
    if (!a) return null
    const toggle = el('input', {
        type: 'checkbox',
        id: 'archive-on',
        checked: a.on ? 'checked' : undefined,
        disabled: busy ? 'disabled' : undefined,
        onchange: (e: Event) => act('archive', () => ask('archive-set', { on: (e.target as HTMLInputElement).checked })),
    })
    const days = el(
        'select',
        {
            id: 'archive-days',
            'aria-label': 'How long to keep each copy',
            disabled: busy ? 'disabled' : undefined,
            onchange: (e: Event) => act('archive', () => ask('archive-set', { days: Number((e.target as HTMLSelectElement).value) })),
        },
        ...[7, 30, 90].map(d => el('option', { value: String(d), selected: a.days === d ? 'selected' : undefined, text: `${d} days` })),
    )
    const confirm =
        confirmClear &&
        el(
            'div',
            { class: 'notice' },
            el('div', { text: "This deletes every saved copy, and it can't be undone." }),
            el(
                'div',
                { class: 'actions' },
                el('button', {
                    class: 'primary',
                    text: 'Clear',
                    onclick: () =>
                        act('archive-clear', async () => {
                            confirmClear = false
                            return ask('archive-clear')
                        }),
                }),
                el('button', {
                    text: 'Cancel',
                    onclick: () => {
                        confirmClear = false
                        redraw()
                    },
                }),
            ),
        )
    const clear =
        !!a.usage?.copies &&
        !confirmClear &&
        el('button', {
            class: 'link',
            text: 'Clear saved copies',
            onclick: () => {
                confirmClear = true
                redraw()
            },
        })
    const body = [
        el(
            'label',
            { class: 'check' },
            toggle,
            el('span', {}, el('strong', { text: 'Posts you read: keep a private copy' }), el('span', { class: 'small muted', text: "Only in this browser. Back on a post's page, Twisitter can tell you which are gone or hidden." })),
        ),
        el(
            'div',
            { class: 'under small' },
            a.on && el('div', {}, 'Keep each copy for ', days),
            // turned off, the copies kept before stay until their days are up
            (a.on || !!a.usage?.copies) && el('div', { class: 'kept' }, el('span', { class: 'muted', text: usageLine(a.usage) }), clear),
            confirm,
            a.on && privateWindow && el('div', { class: 'notice', text: 'This is a private window: Twisitter keeps no copies of what you read here.' }),
            !confirmClear && fold('copies', 'How copies work', el('div', { class: 'muted', text: ARCHIVE_TEXT })),
        ),
    ]
    return el('section', { id: 'archive' }, ...(folded ? [fold('archive', `Posts you read: private copies are ${a.on ? 'on' : 'off'}`, el('div', {}, ...body))] : body))
}

// The page the extension opens when it's installed: what it does, and the two
// steps. The popup has the rest.
function welcomeSection(s: State) {
    return el(
        'section',
        { class: 'welcome' },
        el('p', {
            text: "X can hide a reply from others without telling the person who wrote it. Twisitter looks at your replies as a second account of yours, and tells you when others don't see them.",
        }),
        stepsList(s),
        el('p', { text: 'Then reply on x.com as usual. Twisitter checks each reply a few times over its first month. What it finds is behind its icon in the toolbar.' }),
        !s.second && !s.connecting && el('p', { class: 'small muted', text: `${NOT_KNOWN} ${STILL_WORKS}` }),
        el('p', { class: 'small muted', text: 'Twisitter never posts, likes or follows, and talks to no server but x.com. What it keeps stays in this browser, unless you send a problem report.' }),
    )
}

function devSection() {
    // text, not url: the browser wouldn't send a bare id from a url field
    const post = field(PROBE_ID, { type: 'text', placeholder: 'Post id or link, for the transport probe', 'aria-label': 'Post for the probe' })
    return el(
        'section',
        {},
        el(
            'form',
            {
                class: 'row',
                onsubmit: async (e: Event) => {
                    e.preventDefault()
                    const focalId = (post.value.match(/(\d{5,25})\D*$/) || [])[1]
                    if (!focalId) return
                    devOutput = 'running…'
                    await render()
                    devOutput = JSON.stringify(await ask('dev', { cmd: 'probe', args: { focalId } }), null, 1)
                    await render()
                },
            },
            post,
            el('button', { type: 'submit', class: 'link', text: 'Probe' }),
        ),
        devOutput && el('pre', { class: 'dev', text: devOutput }),
    )
}

// #report, where the popup sends people for Firefox's question
// (report-button.ts). Nothing on it changes, so it's drawn once.
function drawReportPage() {
    const root = document.getElementById('root')!
    if (root.hasChildNodes()) return
    root.append(
        el('header', {}, el('h1', { text: 'Report a problem' })),
        el(
            'section',
            { class: 'welcome' },
            el('p', {
                text: 'Firefox asks one question first: whether Twisitter may share "technical and interaction data". That’s its version, status and log, plus your browser and system, which help find the problem. Choose Allow to have them filled in on the form, or Deny to open the form without them. Nothing is sent until you press Send.',
            }),
            el('p', {}, el('button', { class: 'primary', text: 'Open the report form', onclick: () => void askThenReport() })),
        ),
    )
}

async function render() {
    if (location.hash === '#report') return drawReportPage()
    await targetReady
    await windowReady
    const s = await getState()
    // no answer from the background: what's on screen stays
    if (!s?.tracked) return
    const root = document.getElementById('root')!
    for (const d of Array.from(root.querySelectorAll<HTMLDetailsElement>('details[data-fold]'))) {
        if (d.open) openFolds.add(d.dataset.fold!)
        else openFolds.delete(d.dataset.fold!)
    }
    if (!s.connecting) confirmLoad = false
    const welcome = location.hash === '#welcome'
    const ready = !!s.me && !!s.second
    const others = welcome ? null : othersSection(s)
    // with a step left, the list shows only what earlier checks found
    const listed = !welcome && (ready || s.tracked.some(t => t.last))
    if (answer) answer.at = answerPlace(s)
    const parts: Array<[string, HTMLElement | null | false | undefined]> = [
        ['header', welcome ? el('header', {}, el('h1', { text: 'Welcome to Twisitter' })) : headerPart(s)],
        ['notices', noticesSection(s, welcome)],
        ['welcome', welcome && welcomeSection(s)],
        // over someone's profile, their replies are what the popup was opened for
        ['others', others],
        ['steps', !welcome && !ready && stepsSection(s, !!others)],
        ['replies', listed && repliesSection(s)],
        ['link', !welcome && ready && linkSection(s)],
        ['who', !welcome && ready && whoSection(s)],
        ['archive', !welcome && archiveSection(s, !!others)],
        ['dev', !welcome && s.dev && devSection()],
        // twisitter.com's form, filled in with the version, status and log (report.ts)
        [
            'footer',
            el('footer', {}, el('button', { class: 'link', text: 'Report a problem', onclick: () => void reportProblem() }), el('span', { class: 'muted', text: s.version ? `v${s.version}` : '' })),
        ],
    ]
    const kids: HTMLElement[] = []
    for (const [name, node] of parts)
        if (node) {
            node.dataset.part = name
            kids.push(node)
        }
    // Only the parts that changed are redrawn, each in its place. A part
    // that's the same keeps its nodes, so a field in it is left alone while
    // someone types in it (isEqualNode compares attributes and text, not
    // what's typed). Each part's handlers depend only on what it shows.
    const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null
    const caret = focused instanceof HTMLInputElement && ([focused.selectionStart, focused.selectionEnd, focused.selectionDirection] as const)
    const shown = [...root.children] as HTMLElement[]
    if (shown.length === kids.length && kids.every((k, i) => k.dataset.part === shown[i].dataset.part))
        kids.forEach((k, i) => {
            if (!shown[i].isEqualNode(k)) shown[i].replaceWith(k)
        })
    else root.replaceChildren(...kids)
    // a part that did change gives the focus back to whoever was typing in it,
    // or was on one of its buttons or folds
    const again = focused && !focused.isConnected ? findAgain(focused) : null
    again?.focus({ preventScroll: true })
    if (again instanceof HTMLInputElement) {
        try {
            if (caret && caret[0] !== null && caret[1] !== null) again.setSelectionRange(caret[0], caret[1], caret[2] || undefined)
        } catch {
            /* the field takes no selection */
        }
    }
    // the list is in front of the user: what's hidden has been seen (the badge)
    if (listed && !document.hidden && s.tracked.some(t => t.last && isFinding(t.last) && !t.seen)) ask('mark-seen')
}

if (asPage) document.body.classList.add('tab')
// opened from a note's "Twisitter note": the archive's settings in view
redraw().then(() => {
    if (location.hash === '#archive') document.getElementById('archive')?.scrollIntoView()
})
// a sign-in or a check finishing elsewhere shows up here
const timer = setInterval(() => (document.hidden ? null : busy ? null : redraw()), 4000)
window.addEventListener('unload', () => clearInterval(timer))
// the account, step 1's tab, the second account, a sign-in's end, an
// account check's progress and the archive's switch show at once
const SHOWN_AT_ONCE: string[] = [KEYS.me, KEYS.setupTab, KEYS.second, KEYS.connectPending, KEYS.connectResult, KEYS.accountRun, KEYS.seenTabs, KEYS.archive]
api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SHOWN_AT_ONCE.some(k => k in changes)) redraw()
})
