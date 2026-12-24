// The popup's words for what it knows: what the watched replies come to, what
// a button did, and why something can't be done now. Pure, so the tests read
// them without a page. describe.ts has the words for one reply's state, which
// the note on x.com's pages shares.

import { HIDDEN_STATES, isFinding, type ReplyState } from './check'
import { ago, explain, historyText, positionText, showButton } from './describe'
import { MINUTE, type CheckRecord, type Tracked } from './store'

export interface Trouble {
    state: string
    until?: number
    detail?: string
}
// What the words draw on, of the state the background gives the popup
export interface Known {
    me: { userId: string; screenName: string } | null
    second: { userId: string; screenName: string } | null
    userStatus: Trouble | null
    secondStatus: Trouble | null
    tracked: Tracked[]
}

// A time of day the way the browser's language writes it ("3:12 PM"), on to
// the next whole minute, so it's never before the time itself
export const clock = (t: number): string =>
    new Date(Math.ceil(t / MINUTE) * MINUTE).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const atAbout = (until?: number) => (until ? `at about ${clock(until)}` : 'in about 15 minutes')

// The user's own account, to be signed in on x.com
const you = (s: Known) => (s.me ? `@${s.me.screenName}` : 'you')

const replies = (n: number) => `${n} ${n === 1 ? 'reply' : 'replies'}`
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// --- the list ---

// The user wrote it. One added by its link, or posted here while the second
// account was signed in, may be someone else's.
export const isMine = (t: Tracked, me: Known['me']): boolean => (t.authorId ? t.authorId === me?.userId : t.source !== 'link')

// What the watched replies' latest checks came to
export interface Tally {
    total: number
    // X shows it to its author, but not, or not as usual, to others; or the
    // post's author hid it
    hidden: number
    // under the post, as usual
    shown: number
    // set apart or missing, but for its author too
    same: number
    deleted: number
    // the check couldn't say
    unsure: number
    // no check yet
    waiting: number
}
export function tallyOf(list: Tracked[]): Tally {
    const t: Tally = { total: list.length, hidden: 0, shown: 0, same: 0, deleted: 0, unsure: 0, waiting: 0 }
    for (const { last } of list) {
        if (!last) t.waiting++
        else if (isFinding(last)) t.hidden++
        else if (last.state === 'listed') t.shown++
        else if (last.state === 'deleted') t.deleted++
        else if (HIDDEN_STATES.has(last.state)) t.same++
        else t.unsure++
    }
    return t
}

// "All 5 of your replies", "Both replies you watch"
const every = (n: number, mine: boolean) => `${n === 2 ? 'Both' : `All ${n}`} ${mine ? 'of your replies' : 'replies you watch'}`

// What it comes to, as the list's title. It never says that more was found
// out than was: replies still waiting, or that a check couldn't tell about,
// aren't "not hidden".
export function listTitle(t: Tally, mine: boolean): string {
    if (!t.total) return 'No replies yet'
    const one = mine ? 'Your reply' : 'The reply you watch'
    const all = mine ? `your ${t.total} replies` : `the ${t.total} replies you watch`
    const single = t.total === 1
    if (t.hidden && t.hidden === t.total) return `${single ? one : every(t.total, mine)} ${single ? 'is' : 'are'} hidden`
    if (t.hidden) return `${t.hidden} of ${all} ${t.hidden === 1 ? 'is' : 'are'} hidden`
    if (t.same) {
        const checked = t.same + t.shown + t.deleted
        if (single) return `${one} shows the same to ${mine ? 'you' : 'its author'} and others`
        if (checked < t.total) return `${checked} of ${all} checked so far`
        if (t.same === t.total) return `${every(t.total, mine)} show the same to ${mine ? 'you' : 'their authors'} and others`
        return `${t.shown || 'None'} of ${all} ${t.shown === 1 ? 'shows' : 'show'} normally`
    }
    const known = t.shown + t.deleted
    if (known === t.total) return single ? (t.deleted ? `${one} was deleted` : `${one} isn't hidden`) : known === 2 ? `Neither of ${mine ? 'your replies' : 'the replies you watch'} is hidden` : `None of ${all} are hidden`
    if (known) return known === 1 ? "The one checked so far isn't hidden" : `None of the ${known} checked so far are hidden`
    if (t.waiting === t.total) return single ? `${one} is waiting for its first check` : `${upper(all)} are waiting for their first check`
    return single ? `${one} couldn't be checked` : `${upper(all)} couldn't be checked yet`
}

// The fold with the replies that aren't hidden, by what their checks said
export function restText(t: Tally, mine: boolean): string {
    const rest = t.total - t.hidden
    const kinds = (
        [
            [t.shown, 'shows normally', 'show normally'],
            [t.same, `shows the same to ${mine ? 'you' : 'its author'}`, `show the same to ${mine ? 'you' : 'their authors'}`],
            [t.waiting, 'is waiting for its first check', 'are waiting for their first check'],
            [t.unsure, "couldn't be checked", "couldn't be checked"],
            [t.deleted, 'was deleted', 'were deleted'],
        ] as Array<[number, string, string]>
    ).filter(([n]) => n)
    const words = kinds.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(', ')
    if (kinds.length > 1) return t.hidden ? `The other ${rest}: ${words}` : `See all ${rest}: ${words}`
    // all alike: with none hidden, the title says it already
    if (!t.hidden) return rest === 1 ? 'See it' : rest === 2 ? 'See both' : `See all ${rest}`
    const [n, one, many] = kinds[0]
    return n === 1 ? `1 other ${one}` : `${n} others ${many}`
}

// The newest check that said something, of any reply
export const lastCheck = (list: Tracked[]): number => Math.max(0, ...list.map(t => (t.last && t.last.state !== 'unknown' ? t.last.at : 0)))

// When the checks that find it hidden began: the newest found come first
export function hiddenSince(t: Tracked): number {
    let at = t.last?.at || 0
    for (const h of [...(t.history || [])].reverse()) {
        if (!HIDDEN_STATES.has(h.state)) break
        at = h.at
    }
    return at
}

// --- one reply ---

// One sentence: what the account that looked sees, or why the check couldn't
// say. '' where the state's own label says it all. `goesOn`: checks run by
// themselves, now or once a pause or a sign-in ends.
export function inShort(t: Tracked, mine: boolean, goesOn = true): string {
    const { last } = t
    if (!last) return ''
    const { state, viewer } = last
    // set apart or missing for its author too, so X isn't keeping it from others alone
    const too = HIDDEN_STATES.has(state) && !isFinding(last) ? ` ${mine ? 'Your own' : "Its author's"} view doesn't list it as usual either.` : ''
    switch (state) {
        case 'probable_spam':
            return `${viewer} sees it only after clicking "${showButton(last.section)}".${too}`
        case 'missing':
            return `${viewer} doesn't see it under the post at all. It opens only from a direct link.${too}`
        case 'hidden_by_author':
            return `${viewer} finds it only on the post's hidden-replies page.`
        case 'unavailable':
            return `${viewer} gets "This Post is unavailable" instead of it.${too}`
        case 'parent_unavailable':
            return explain(state, viewer)
        case 'unknown':
            return unsureText(last, goesOn && t.nextCheckAt < Number.MAX_SAFE_INTEGER)
        default:
            return ''
    }
}

// X no longer takes a request the way Twisitter makes it. Twisitter learns each
// from the page that makes it (inject.ts, learnOp), and a check reads a post's
// page and its hidden replies, so both have to be opened.
const OPEN_BOTH = 'open any post on x.com, and "View hidden replies" in its three-dot menu'
const STOPPED: Record<string, string> = {
    rate_limited: 'X asked for a pause during the check.',
    signed_out: 'X stopped taking a sign-in during the check.',
    stale_client: `X changed its web app. For Twisitter to pick up the change, ${OPEN_BOTH}.`,
    error: "x.com didn't answer the check, or not as it should.",
}
// A check that couldn't say though X answered, by its own account of it (check.ts)
const plainDetail = (detail: string): string =>
    /^not in the pages/.test(detail)
        ? "The post has more replies than a check reads, and it wasn't among those."
        : /only its author's view tells/.test(detail)
          ? "Its page shows no post: it was deleted, or X keeps it from others, and only its author's view would tell which."
          : `${upper(detail || "the check couldn't say")}.`
// again: another check of it is due by itself
const unsureText = (r: CheckRecord, again: boolean): string =>
    `${r.stop ? STOPPED[r.stop] || STOPPED.error : plainDetail(r.detail)}${again ? ' Twisitter tries again by itself.' : ''}`

// The rest of what the checks saw, for "How it was checked"
export function evidence(t: Tracked, mine: boolean): string {
    const { last } = t
    if (!last) return ''
    const { state, viewer, section } = last
    const finding = isFinding(last)
    const held = finding && last.graduated === false ? `X also holds ${mine ? 'your' : "its author's"} account back until it's sure a person runs it (X's "Unlock more on X" notice)` : ''
    const parts = [
        state === 'probable_spam' && "It's there in Relevant order only. In Recent order it isn't there at all.",
        state === 'missing' && "It isn't there in any order.",
        state === 'hidden_by_author' && "X doesn't tell a reply's writer that the post's author hid it.",
        finding && last.authorSees === true && `X shows it to ${mine ? 'you' : 'its author'} as normal.`,
        held && (state === 'probable_spam' ? `${held}, a common reason for this.` : `${held}.`),
        finding && last.viewerGraduated === false && `X was also holding ${viewer} back when it signed in, so its view may differ from most people's.`,
        last.quality && state !== 'listed' && `X's data files it as "${last.quality}"${last.authorQuality && last.authorQuality !== last.quality ? `, and as "${last.authorQuality}" for its author` : ''}.`,
        state !== 'deleted' && state !== 'parent_unavailable' && positionText(last.position, viewer, section),
        historyText(t.history),
        // one that stopped early says where, in the check's own words
        `Checked ${ago(last.at)} as ${viewer}${last.stop ? ` (${last.detail})` : ''}.`,
        t.lastTry && `Checked again ${ago(t.lastTry.at)}, but that check couldn't say (${t.lastTry.detail}).`,
    ]
    return parts.filter(Boolean).join(' ')
}

// --- what a button did ---

// A round, as the background reports it (monitor.ts, TickReport)
export interface Round {
    skipped?: string
    tab?: string
    checked: Array<{ id: string; state: string; hidden?: boolean; wasHidden?: boolean; stop?: string }>
}

export const pauseText = (until?: number): string => `X asked for a pause. Checks go on ${atAbout(until)}, by themselves.`

// Why a round read nothing, or nothing more. '' when a notice at the top says
// it: X's pause for the second account, or a sign-in X stopped taking.
function skippedText(why: string): string {
    switch (why) {
        case 'second_rate_limited':
        case 'second_signed_out':
            return ''
        case 'read_budget':
            return 'Twisitter reached its own limit on reads from X. Checks go on by themselves in about 15 minutes.'
        case 'connecting':
            return 'A second account is signing in. Checks go on once that ends.'
        case 'second_account_changed':
            return 'The second account changed meanwhile. Check again.'
        case 'no_second_account':
            return 'Connect a second account first.'
        default:
            return "The check didn't run. Try again."
    }
}

// Why a check stopped before it could say, the same way
function stoppedText(stop: string | undefined, s: Known): string {
    if (!stop || stop === 'signed_out') return ''
    if (stop === 'stale_client') return `X changed its web app. ${upper(OPEN_BOTH)}. Then check again.`
    if (stop !== 'rate_limited') return "x.com didn't answer, or not as it should. Twisitter tries again by itself."
    // the pause can be for the user's own account, whose view the check compares
    if (s.secondStatus?.state === 'rate_limited' || s.userStatus?.state !== 'rate_limited') return ''
    return `X asked for a pause with your own account. Checks that need its view go on ${atAbout(s.userStatus.until)}.`
}

// A check that needs the user's own view, which can't be read now
const backAsYou = (s: Known, what: string) =>
    s.userStatus?.state === 'rate_limited'
        ? `${what} can be checked once X's pause for your own account ends, ${atAbout(s.userStatus.until)}.`
        : `${what} can be checked once x.com is signed in as ${you(s)} again.`

// Why "Check now" couldn't read the user's own Replies tab, where it finds the
// newest ones (monitor.ts, TickReport.tab)
function tabText(why: string, s: Known): string {
    const what = `Twisitter couldn't look for ${s.tracked.length ? 'newer ones' : 'your recent replies'}`
    switch (why) {
        case 'rate_limited':
            return `${what}: X asked for a pause with your own account. Check again ${atAbout(s.userStatus?.until)}.`
        case 'signed_out':
            // its notice says so, right by an answer that has more to tell
            if (s.tracked.length) return ''
            return `${what}: that needs x.com signed in as ${you(s)}.`
        case 'other_account':
            return `${what}: that needs x.com signed in as ${you(s)}.`
        case 'stale_client':
            // only a Replies tab teaches this read (inject.ts, learnOp)
            return `${what}: X changed its web app. Open the Replies tab of your own profile on x.com, then check again.`
        default:
            return `${what}: x.com didn't answer, or not as it should. Check again in a few minutes.`
    }
}

// "Check now": what it checked, what's new, and what kept it from the rest.
// '' when a notice says all there is.
export function roundText(r: Round, s: Known): string {
    const { checked, skipped } = r
    const total = s.tracked.length
    const mine = s.tracked.every(t => isMine(t, s.me))
    const skip = skipped ? skippedText(skipped) : ''
    const tab = r.tab ? tabText(r.tab, s) : ''
    if (!checked.length) {
        if (skipped) return skip
        // with some watched and none checked: they all need the user's own
        // view, which can't be read (monitor.ts, rolesFor)
        if (total) return backAsYou(s, 'The replies you watch')
        return tab || 'No replies to check yet. Reply on x.com, or paste a link to a reply below.'
    }
    const told = checked.filter(c => c.state !== 'unknown')
    const ended = checked[checked.length - 1].stop
    const stop = stoppedText(ended, s)
    // what kept it from the rest, or else from any newer ones: one reason is
    // enough, and a notice at the top may say it already
    const why = skip || (ended ? stop : tab)
    if (!told.length) {
        if (stop) return [stop, skip].filter(Boolean).join(' ')
        return [`Checked ${replies(checked.length)}, but couldn't tell whether ${checked.length === 1 ? "it's" : "they're"} hidden.`, why].filter(Boolean).join(' ')
    }
    // the only one watched: what came of it
    if (total <= 1) return [oneText({ checked: told }, s), why].filter(Boolean).join(' ')
    const what =
        told.length >= total
            ? `Checked ${every(total, mine).replace(/^./, c => c.toLowerCase())}.`
            : `Checked ${told.length} of ${mine ? `your ${total} replies` : `the ${total} replies you watch`}.`
    const found = told.filter(c => c.hidden && !c.wasHidden).length
    const back = told.filter(c => c.wasHidden && !c.hidden).length
    const news =
        [found && `${found} more ${found === 1 ? 'is' : 'are'} hidden.`, back && `${back} ${back === 1 ? "isn't" : "aren't"} hidden any more.`].filter(Boolean).join(' ') || 'Nothing new.'
    const short = checked.length - told.length
    return [what, news, short && `${short} couldn't be checked.`, why].filter(Boolean).join(' ')
}

const NOW: Partial<Record<ReplyState, string>> = {
    listed: 'others see it.',
    deleted: "it's deleted.",
    parent_unavailable: "the post it replies to can't be seen.",
}
// "Check again" on one reply
export function oneText(r: Round, s: Known): string {
    const [c] = r.checked
    if (!c) return r.skipped ? skippedText(r.skipped) : backAsYou(s, 'It')
    if (c.state === 'unknown') return stoppedText(c.stop, s) || "Checked, but couldn't tell this time."
    if (c.hidden) return c.wasHidden ? 'Checked: still hidden.' : "Checked: it's hidden."
    return `Checked: ${c.wasHidden && c.state === 'listed' ? 'others see it again.' : NOW[c.state as ReplyState] || 'it shows the same to its author.'}`
}

// When a reply just added gets its first check, if not at once
function laterText(why: string, s: Known): string {
    switch (why) {
        case 'second_rate_limited':
            return `It's checked once X's pause ends, ${atAbout(s.secondStatus?.until)}.`
        case 'second_signed_out':
            return `It's checked once ${s.second ? `@${s.second.screenName}` : 'the second account'} is connected again.`
        case 'read_budget':
            return "It's checked in about 15 minutes, once Twisitter's own limit on reads allows."
        case 'connecting':
            return "It's checked once the second account's sign-in ends."
        default:
            return "It's checked within a few minutes."
    }
}

// "Check reply" with a link that went in
export function linkText(r: { already?: boolean; report?: Round }, s: Known): string {
    const first = r.already ? "You're watching that one already." : 'Added.'
    const { checked = [], skipped } = r.report || {}
    const [c] = checked
    if (!c) return `${first} ${skipped ? laterText(skipped, s) : backAsYou(s, 'It')}`
    if (c.state === 'unknown') return `${first} ${stoppedText(c.stop, s) || "The check couldn't tell this time."}`
    // "Checked: it's hidden." without its first word
    const [, what] = oneText(r.report!, s).split(/: /, 2)
    return `${first} ${upper(what)}`
}

// --- what's wrong ---

const SIGN_IN_PROBLEMS: Record<string, string> = {
    same_account: "That's your own account, so it can't be the second one. You're still signed in to it. Connect again with a different account.",
    not_signed_in: 'The sign-in ended before an account signed in. Your own login is back.',
    unconfirmed: "X didn't say who signed in, so nothing was saved. Your own login is back. Try again.",
    cancelled: 'Sign-in cancelled. Your own login is back.',
    timed_out: 'The sign-in took more than 15 minutes, so it ended. Your own login is back.',
    no_tab: "Couldn't open X's login page.",
    already_connecting: 'A sign-in is already open.',
    connecting: 'A sign-in is open. Finish it or cancel it first.',
    no_x_tab: "Couldn't open x.com.",
    not_connecting: 'No sign-in is open.',
}
const LINK_PROBLEMS: Record<string, string> = {
    not_a_post_link: "That isn't a link to a reply. Open the reply itself, then copy its link.",
    not_a_reply: 'That link is a post, not a reply. Twisitter checks replies.',
    not_found: "X has no reply at that link now. It may be deleted, or from an account you can't see.",
    no_answer: "x.com didn't answer. Check your connection, then try again.",
    x_error: 'X answered with an error. Try again in a few minutes.',
    signed_out: 'X stopped taking your sign-in. Sign in on x.com, then try again.',
    stale_client: 'X changed its web app. Open any post on x.com, then try again.',
    connecting: 'A second account is signing in. Try again once that ends.',
}
const ACCOUNT_PROBLEMS: Record<string, string> = {
    already_checking: 'A check is running already.',
    no_replies_tab: 'Open the Replies tab first, and scroll as far as you want checked.',
    no_replies: 'No replies to other accounts on the Replies tab yet. Scroll it, then check.',
    unknown_user: 'Twisitter needs to know your own X account first: step 1.',
    own_account: 'These are your own replies, which Twisitter watches already.',
    needs_second: 'You mute or block this account, so X keeps its replies from you. Connect a second account to check it.',
    no_tab: "Couldn't reach that x.com tab.",
    connecting: SIGN_IN_PROBLEMS.connecting,
}

// Nothing can be read as this account now: why, and until when
function cantRead(who: 'user' | 'second', s: Known): string {
    const status = who === 'user' ? s.userStatus : s.secondStatus
    const name = who === 'user' ? 'your account' : s.second ? `@${s.second.screenName}` : 'the second account'
    switch (status?.state) {
        case 'rate_limited':
            return `X isn't taking reads with ${name} right now. Try again ${atAbout(status.until)}.`
        case 'other_account':
            return `x.com in this browser is signed in as ${status.detail || 'your second account'} now. Switch back to ${s.me ? `@${s.me.screenName}` : 'your own account'} there, then try again.`
        case 'signed_out':
            return who === 'user' ? LINK_PROBLEMS.signed_out : `X no longer accepts ${name}'s sign-in. Connect it again, then try again.`
        default:
            // it ended meanwhile
            return `X wasn't taking reads with ${name} just then. Try again.`
    }
}

// An error's code, in words, for what was asked: a sign-in, a link or an
// account check
export function problemText(code: unknown, about: 'sign-in' | 'link' | 'account', s: Known): string {
    const key = String(code || 'no answer')
    if (about === 'link' && key === 'rate_limited') return `X asked for a pause. Try the link again ${atAbout(s.userStatus?.until)}.`
    if (about === 'account' && key === 'user_trouble') return cantRead('user', s)
    if (about === 'account' && key === 'second_trouble') return cantRead('second', s)
    const words = about === 'link' ? LINK_PROBLEMS : about === 'account' ? ACCOUNT_PROBLEMS : SIGN_IN_PROBLEMS
    return words[key] || `That didn't work (${key.slice(0, 160)}). If it keeps happening, report a problem.`
}

// Why an account check stopped before its end, and how to go on
export function accountStopText(stop: string | undefined, reader: string, s: Known): string {
    switch (stop) {
        case 'read_limit':
            return 'Twisitter keeps under a set number of reads per 15 minutes. Check again later to go on.'
        case 'rate_limited': {
            const until = (reader === 'second' ? s.secondStatus : s.userStatus)?.until
            return `X asked for a pause. Check again ${until ? atAbout(until) : 'later'} to go on.`
        }
        case 'signed_out':
            return 'X stopped taking the sign-in it reads with.'
        case 'stale_client':
            return `X changed its web app. ${upper(OPEN_BOTH)}. Then check again.`
        case 'connecting':
            return 'A second account began signing in.'
        case 'account_changed':
            return 'The account it reads with changed.'
        case 'other_account':
            return 'x.com in this browser is signed in to your second account now.'
        case 'cut_off':
            return 'It was cut off. Check again to go on.'
        case 'failing':
            return "X's answers kept failing. Check again later to go on."
        case 'reader_mutes':
            return "X says the account it read with mutes or blocks this account, so its view isn't an outsider's."
        case 'reader_follows':
            return 'X says you follow this account, so the next check reads as your second account. Check again to go on.'
        default:
            return stop || 'It ended early.'
    }
}
