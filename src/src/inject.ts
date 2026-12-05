// Runs in the PAGE's world (a MAIN-world content script on Chrome, a script
// tag on Firefox), so it can see the page's own XHR traffic. It reads:
//   - CreateTweet answers: the replies the user posts here;
//   - the page's TweetDetail, ModeratedTimeline and UserRepliesTimeline
//     requests: their queryIds and feature flags, which X changes with each
//     new web client, and the web app's token;
//   - UserRepliesTimeline answers: a Replies tab the user opened, theirs or
//     another account's, and whether it was the tab's first page;
//   - TweetDetail answers: a post's page and its replies, with the request's
//     post, cursor and order, for the personal archive. The content script
//     drops them while the archive is off.
// It sends what it finds to the content script with window.postMessage. It
// makes no requests and changes nothing on the page.

import { createdTweet, repliesTabCapture } from './capture'
import { MSG_SOURCE } from './constants'

export {}

const WATCHED_OPS = ['TweetDetail', 'ModeratedTimeline', 'UserRepliesTimeline']

function send(msg: Record<string, unknown>) {
    window.postMessage({ source: MSG_SOURCE, ...msg }, window.location.origin)
}

const parseJson = (s: unknown): any => {
    try {
        return typeof s === 'string' && s ? JSON.parse(s) : null
    } catch {
        return null
    }
}

// /i/api/graphql/<queryId>/<Operation>
const graphqlOp = (url: string): { queryId: string; name: string; params: URLSearchParams } | null => {
    try {
        const u = new URL(url, location.origin)
        const m = u.pathname.match(/\/graphql\/([A-Za-z0-9_-]+)\/([A-Za-z]+)$/)
        return m ? { queryId: m[1], name: m[2], params: u.searchParams } : null
    } catch {
        return null
    }
}

const learnedOps = new Set<string>()
function learnOp(op: { queryId: string; name: string; params: URLSearchParams }) {
    if (!WATCHED_OPS.includes(op.name)) return
    const features = parseJson(op.params.get('features'))
    const fieldToggles = parseJson(op.params.get('fieldToggles'))
    const key = `${op.name}:${op.queryId}:${op.params.get('features')}:${op.params.get('fieldToggles')}`
    if (learnedOps.has(key) || !features) return
    learnedOps.add(key)
    send({ type: 'learned-op', name: op.name, queryId: op.queryId, features, ...(fieldToggles && { fieldToggles }) })
}

let bearerSent = ''
function learnBearer(value: string) {
    const m = /^Bearer (\S+)$/.exec(value)
    if (m && m[1] !== bearerSent) {
        bearerSent = m[1]
        send({ type: 'bearer', value: m[1] })
    }
}

function onCreateTweet(requestBody: any, responseJson: any) {
    const tweet = createdTweet(requestBody, responseJson)
    if (tweet) send({ type: 'created-reply', ...tweet })
}

// The longest answer passed on: a post page's answers run to a few hundred KB
const MAX_ANSWER_CHARS = 5000000

// A post's page or more of its replies, as the page loaded it, for the
// personal archive (archive-page.ts): the post it's for, the cursor and the
// order it asked for, and X's answer as it came
function onTweetDetail(params: URLSearchParams, responseText: string) {
    const v = parseJson(params.get('variables'))
    const focalTweetId = v?.focalTweetId
    if (typeof focalTweetId !== 'string' || !/^\d{1,25}$/.test(focalTweetId) || !responseText || responseText.length > MAX_ANSWER_CHARS) return
    send({
        type: 'tweet-detail',
        focalTweetId,
        ...(typeof v.cursor === 'string' ? { cursor: v.cursor.slice(0, 2000) } : {}),
        ...(typeof v.rankingMode === 'string' ? { rankingMode: v.rankingMode.slice(0, 40) } : {}),
        text: responseText,
    })
}

// Any profile's Replies tab: the user's own adds replies to watch, another's
// is what an account check covers (account-check.ts)
function onRepliesTab(params: URLSearchParams, responseJson: any) {
    const page = repliesTabCapture(parseJson(params.get('variables')), responseJson)
    if (page) send({ type: 'replies-tab', ...page })
}

function onAnswer(url: string, method: string, requestBody: any, responseText: string) {
    const op = graphqlOp(url)
    if (!op) return
    if (op.name === 'CreateTweet' && method === 'POST') onCreateTweet(parseJson(requestBody), parseJson(responseText))
    else if (op.name === 'UserRepliesTimeline') onRepliesTab(op.params, parseJson(responseText))
    else if (op.name === 'TweetDetail') onTweetDetail(op.params, responseText)
}

// The answers the page hook reads
const ANSWERS_READ = ['CreateTweet', 'UserRepliesTimeline', 'TweetDetail']

declare global {
    interface Window {
        __twisitter_hooked?: boolean
    }
}
// One set of hooks per page, even if this runs again (an extension reload
// with the tab open): the old hooks keep posting, and the new content script
// hears them.
if (!window.__twisitter_hooked) {
    window.__twisitter_hooked = true
    installHooks()
}

function installHooks() {
    const proto = XMLHttpRequest.prototype
    const open = proto.open
    const setHeader = proto.setRequestHeader
    const sendXhr = proto.send
    proto.open = function (this: any, ...args: any[]) {
        this.__twisitter = { method: String(args[0] || 'GET').toUpperCase(), url: String(args[1] || '') }
        return (open as any).apply(this, args)
    }
    proto.setRequestHeader = function (this: any, name: string, value: string) {
        try {
            const lower = String(name).toLowerCase()
            if (lower === 'authorization' && this.__twisitter && graphqlOp(this.__twisitter.url)) learnBearer(String(value))
            if (__DEV__ && lower === 'x-client-transaction-id' && this.__twisitter) {
                const op = graphqlOp(this.__twisitter.url)
                if (op?.name === 'TweetDetail') send({ type: 'dev-txid', path: new URL(this.__twisitter.url, location.origin).pathname, value: String(value) })
            }
        } catch {
            /* never disturb the page */
        }
        return setHeader.call(this, name, value)
    }
    proto.send = function (this: any, body?: any) {
        const info = this.__twisitter
        try {
            const op = info && graphqlOp(info.url)
            if (op) {
                learnOp(op)
                if (ANSWERS_READ.includes(op.name))
                    this.addEventListener('load', () => {
                        try {
                            if (this.status === 200) onAnswer(info.url, info.method, body, String(this.responseText || ''))
                        } catch {
                            /* ignore */
                        }
                    })
            }
        } catch {
            /* ignore */
        }
        return sendXhr.call(this, body)
    }

    // X's client uses XHR; fetch is watched too in case that changes
    const origFetch = window.fetch
    window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
        const [input, init] = args
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
        const method = String(init?.method || (input as Request)?.method || 'GET').toUpperCase()
        const op = url ? graphqlOp(url) : null
        if (op) {
            try {
                learnOp(op)
            } catch {
                /* ignore */
            }
        }
        const res = await origFetch.apply(this, args as any)
        if (op && ANSWERS_READ.includes(op.name) && res.ok) {
            res.clone()
                .text()
                .then(text => onAnswer(url, method, init?.body, text))
                .catch(() => {})
        }
        return res
    }
}
