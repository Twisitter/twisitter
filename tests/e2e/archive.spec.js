import { dev, expect, fakeXPage, popupUrl, signedInAs, test } from './fixtures.js'

// The personal archive end to end: a post's page as X's web app loads it (an
// XHR the page hook sees, then the articles drawn), what the background keeps,
// the note on a later visit, "Check them" as the user, and the popup's
// settings. The answers are built the way X lays them out (tests/unit/helpers.ts
// builds the same ones for the unit tests).

const F = '1000000000000000011'
// the replies the user reads on F's page, and what becomes of each
const R = {
    fold: '1900000000000000061', // behind "Show probable spam" now
    listed: '1900000000000000062', // further down, on the list's next page
    hidden: '1900000000000000063', // on F's hidden replies
    gone: '1900000000000000064', // deleted
    dropped: '1900000000000000065', // there on its own page, in no part of the list
    suspended: '1900000000000000066', // from an account X suspended since
}
const me = { userId: '200000009', screenName: 'you', at: Date.now() }
const PAGE_URL = `https://x.com/writer/status/${F}`

const tweet = (id, { replyTo, text, conv = F } = {}) => ({
    __typename: 'Tweet',
    rest_id: id,
    core: { user_results: { result: { __typename: 'User', rest_id: '200000005', core: { screen_name: 'writer', name: 'A Writer' } } } },
    legacy: {
        full_text: text ?? `words of ${id}`,
        created_at: 'Mon Jan 05 12:00:00 +0000 2026',
        conversation_id_str: conv,
        ...(replyTo ? { in_reply_to_status_id_str: replyTo } : {}),
        reply_count: 0,
        retweet_count: 0,
        favorite_count: 1,
    },
})
const item = result => ({ itemType: 'TimelineTweet', tweet_results: { result } })
const single = (id, result) => ({ entryId: `tweet-${id}`, content: { entryType: 'TimelineTimelineItem', itemContent: item(result) } })
const thread = result => ({
    entryId: `conversationthread-${result.rest_id}`,
    content: { entryType: 'TimelineTimelineModule', items: [{ entryId: `conversationthread-${result.rest_id}-tweet-${result.rest_id}`, item: { itemContent: item(result) } }] },
})
const cursor = (value, cursorType, actionText) => ({
    entryId: `cursor-${cursorType.toLowerCase()}-${value}`,
    content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTimelineCursor', value, cursorType, ...(actionText ? { displayTreatment: { actionText } } : {}) } },
})
const page = entries => ({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries', entries }] } } })
const reply = id => tweet(id, { replyTo: F, text: `the reply ${id}` })

// X's answers, the first visit's and how things stand later
function answers() {
    const first = { [`TweetDetail:${F}:`]: page([single(F, tweet(F, { text: 'the post' })), ...Object.values(R).map(id => thread(reply(id)))]) }
    const later = {
        // F, with "Show probable spam" and a next page, as the page and the check read it
        [`TweetDetail:${F}:`]: page([single(F, tweet(F, { text: 'the post' })), cursor('c-spam', 'ShowMoreThreads', 'Show probable spam'), cursor('c-more', 'Bottom')]),
        [`TweetDetail:${F}:c-spam`]: page([
            { entryId: 'label-0', content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineLabel', text: 'Probable spam' } } },
            thread(reply(R.fold)),
        ]),
        [`TweetDetail:${F}:c-more`]: page([thread(reply(R.listed))]),
        // each reply on its own page
        [`TweetDetail:${R.hidden}:`]: page([single(F, tweet(F)), single(R.hidden, reply(R.hidden))]),
        [`TweetDetail:${R.dropped}:`]: page([single(F, tweet(F)), single(R.dropped, reply(R.dropped))]),
        [`TweetDetail:${R.gone}:`]: page([{ entryId: `tweet-${R.gone}`, content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: {} } } }]),
        [`TweetDetail:${R.suspended}:`]: page([single(R.suspended, { __typename: 'TweetUnavailable', reason: 'Suspended' })]),
        // F's hidden replies
        [`ModeratedTimeline:${F}:`]: {
            data: { tweet: { result: { __typename: 'Tweet', timeline_response: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [single(R.hidden, reply(R.hidden))] }] } } } } },
        },
    }
    return { first, later }
}

// F's page, as X's web app loads it: the answer first, then the articles.
// `more(cursor)` asks for more of the list, as the app does on a scroll.
function postPage(shown) {
    const articles = shown.map(id => ({ user: 'writer', id, text: id === F ? 'the post' : `the reply ${id}` }))
    return fakeXPage({
        head: signedInAs(me.userId, me.screenName),
        script: `
        const detail = (more, onload) => {
            const get = new XMLHttpRequest()
            get.open('GET', '/i/api/graphql/DetailQuery1/TweetDetail?variables=' + encodeURIComponent(JSON.stringify({ focalTweetId: '${F}', ...more, with_rux_injections: false, rankingMode: 'Relevance' })) + '&features=' + encodeURIComponent(JSON.stringify({ a_flag: true })))
            get.onload = onload
            get.send()
        }
        window.more = cursor => new Promise(done => detail({ cursor }, () => done()))
        addEventListener('load', () => {
            detail({}, () => {
                document.querySelector('main').innerHTML = ${JSON.stringify(
                    articles
                        .map(
                            a =>
                                `<article data-testid="tweet"><div><a href="/${a.user}/status/${a.id}"><time datetime="2026-01-05T12:00:00.000Z">Jan 5</time></a></div><div><div data-testid="tweetText">${a.text}</div></div></article>`,
                        )
                        .join(''),
                )}
            })
        })`,
    })
}

// x.com/home, from where X's web app moves between pages without a load:
// `go(path, focal, articles)` changes the address, reads the post's answer
// as the app does (a TweetDetail XHR the page hook sees), then draws its
// articles. No focal post: the address alone, and an empty page.
function appPage() {
    return fakeXPage({
        head: signedInAs(me.userId, me.screenName),
        script: `
        window.go = (path, focal, articles) => new Promise(done => {
            history.pushState({}, '', path)
            const draw = () => {
                document.querySelector('main').innerHTML = articles
                    .map(a => '<article data-testid="tweet"><div><a href="/' + a.user + '/status/' + a.id + '"><time datetime="2026-01-05T12:00:00.000Z">Jan 5</time></a></div><div><div data-testid="tweetText">' + a.text + '</div></div></article>')
                    .join('')
                done()
            }
            if (!focal) return draw()
            const get = new XMLHttpRequest()
            get.open('GET', '/i/api/graphql/DetailQuery1/TweetDetail?variables=' + encodeURIComponent(JSON.stringify({ focalTweetId: focal, with_rux_injections: false, rankingMode: 'Relevance' })) + '&features=' + encodeURIComponent(JSON.stringify({ a_flag: true })))
            get.onload = draw
            get.send()
        })`,
    })
}
const go = (page, path, focal, articles = []) => page.evaluate(([path, focal, articles]) => window.go(path, focal, articles), [path, focal, articles])
const articlesOf = (...posts) => posts.map(([id, text]) => ({ user: 'writer', id, text }))

// Routes x.com: F's page (showing `shown`), and X's answers from `table()`.
// Each read is noted with who made it: the page, or the background.
async function routeX(context, view) {
    const reads = []
    await context.route(PAGE_URL, route => route.fulfill({ status: 200, contentType: 'text/html', body: postPage(view.shown) }))
    await context.route(/^https:\/\/x\.com\/i\/api\/graphql\//, route => {
        const request = route.request()
        const url = new URL(request.url())
        const op = url.pathname.split('/').pop()
        const v = JSON.parse(url.searchParams.get('variables') || '{}')
        const key = `${op}:${v.focalTweetId || v.rootTweetId || ''}:${v.cursor || ''}`
        reads.push(`${request.serviceWorker() ? 'background' : 'page'} ${key}`)
        const body = view.table[key]
        if (body === undefined) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"errors":[{"message":"no route"}]}' })
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    return reads
}

// The note sits in a closed shadow root, which page scripts and Playwright's
// locators can't reach. The DevTools protocol can: it reads the note's words
// and its buttons, and clicks one as a person would (a trusted click), or
// from a script (an untrusted one).
async function onNote(page, work) {
    const cdp = await page.context().newCDPSession(page)
    try {
        const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
        const kids = n => [...(n.children || []), ...(n.shadowRoots || [])]
        const find = n => {
            const attrs = n.attributes || []
            for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === 'class' && attrs[i + 1].split(/\s+/).includes('twisitter-archive-note')) return n
            for (const c of kids(n)) {
                const found = find(c)
                if (found) return found
            }
            return null
        }
        const host = find(root)
        if (!host) return await work(cdp, null)
        const shadow = host.shadowRoots?.[0]
        const textOf = n => (n.nodeName === 'STYLE' ? '' : n.nodeType === 3 ? n.nodeValue : kids(n).map(textOf).join(''))
        const buttons = []
        const collect = n => {
            if (n.nodeName === 'BUTTON') buttons.push({ text: textOf(n), backendNodeId: n.backendNodeId })
            kids(n).forEach(collect)
        }
        if (shadow) collect(shadow)
        return await work(cdp, { mode: shadow?.shadowRootType, text: shadow ? textOf(shadow) : '', buttons, inArticleOf: await articleOf(cdp, host) })
    } finally {
        await cdp.detach()
    }
}
// the post whose article holds the note
async function articleOf(cdp, host) {
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: host.backendNodeId })
    const { result } = await cdp.send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function () { const a = this.closest('article'); const link = a && a.querySelector('a[href*="/status/"]'); return link ? link.getAttribute('href').split('/status/')[1] : null }`,
        returnByValue: true,
    })
    return result.value
}
const noteNow = page => onNote(page, (_cdp, note) => note)
async function clickNote(page, label, { trusted = true } = {}) {
    await onNote(page, async (cdp, note) => {
        const button = note?.buttons.find(b => b.text === label)
        if (!button) throw new Error(`no "${label}" button in the note: ${JSON.stringify(note)}`)
        if (!trusted) {
            const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: button.backendNodeId })
            await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click() }' })
            return
        }
        const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: button.backendNodeId })
        const q = model.content
        await page.mouse.click((q[0] + q[4]) / 2, (q[1] + q[5]) / 2)
    })
}
const copiesKept = async worker => (await dev(worker, 'state')).archive?.usage?.copies ?? 0
// the post pages where the background places x.com's tabs now
const tabPlaces = async worker => Object.values((await worker.evaluate(() => chrome.storage.session.get('archive_tabs'))).archive_tabs || {}).map(t => t.post).filter(Boolean)

test("off, as it starts: a post's page keeps nothing and shows no note", async ({ context, worker }) => {
    const { first } = answers()
    const reads = await routeX(context, { shown: [F, ...Object.values(R)], table: first })
    await dev(worker, 'set-local', { me })
    const page = await context.newPage()
    await page.goto(PAGE_URL)
    await expect(page.locator('article')).toHaveCount(7)
    await page.waitForTimeout(3000)
    expect(await copiesKept(worker)).toBe(0)
    expect(await noteNow(page)).toBeNull()
    expect(reads).toEqual([`page TweetDetail:${F}:`])
})

test('on: keeps what was read, counts what a later visit no longer shows, and "Check them" says why', async ({ context, worker }) => {
    test.setTimeout(120000)
    const { first, later } = answers()
    const view = { shown: [F, ...Object.values(R)], table: first }
    const reads = await routeX(context, view)
    await dev(worker, 'set-local', { me, archive: { on: true, days: 30, resetAt: 0 } })

    // the first visit: the post and its six replies, on screen
    const page = await context.newPage()
    await page.goto(PAGE_URL)
    await expect(page.locator('article')).toHaveCount(7)
    await expect.poll(() => copiesKept(worker), { timeout: 15000 }).toBe(7)
    expect(await noteNow(page)).toBeNull()

    // later: X serves F without the replies; the page shows F alone
    view.shown = [F]
    view.table = later
    await page.goto(PAGE_URL)
    await expect.poll(async () => (await noteNow(page))?.text || '', { timeout: 15000 }).toContain("6 posts you read here haven't loaded yet.")
    const note = await noteNow(page)
    expect(note.mode).toBe('closed')
    expect(note.inArticleOf).toBe(F)
    expect(note.buttons.map(b => b.text)).toContain('Check them')
    // nothing but the page's own load has read anything
    expect(reads.filter(r => r.startsWith('background'))).toEqual([])

    // a script's click, and a page message asking for a check, do nothing
    await clickNote(page, 'Check them', { trusted: false })
    await page.evaluate(post => window.postMessage({ source: 'twisitter-page', type: 'archive-check', post }, location.origin), F)
    await page.waitForTimeout(3000)
    expect(reads.filter(r => r.startsWith('background'))).toEqual([])
    expect((await noteNow(page)).text).toContain("6 posts you read here haven't loaded yet.")

    // a person's click: the check, as the user
    await clickNote(page, 'Check them')
    await expect.poll(async () => (await noteNow(page))?.text || '', { timeout: 60000 }).toContain('Hidden by the post')
    const shown = (await noteNow(page)).text
    // one first line for all of them, then the hidden ones, then the one X
    // dropped, then a sentence for the rest
    expect(shown.match(/Twisitter note/g)).toHaveLength(1)
    const inOrder = [
        "2 of the 6 posts you read here are hidden now, and 1 isn't in the list.",
        "Hidden by the post's author",
        `the reply ${R.hidden}`,
        'Probable spam',
        `the reply ${R.fold}`,
        'Not in the list now',
        `the reply ${R.dropped}`,
        "1 is from an account X suspended. 1 isn't on X for you now. The other one is still in the list, further down.",
    ].map(words => shown.indexOf(words))
    expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b))
    expect(inOrder[0]).toBeGreaterThan(-1)
    // an account X suspended: said, with none of its words, since they'd come
    // from the copy the page sent
    expect(shown).not.toContain(`the reply ${R.suspended}`)
    expect(shown).not.toContain('Your copy')
    // other words only from X's answers now, never ids, and none for the deleted or listed ones
    expect(shown).not.toContain(`the reply ${R.gone}`)
    expect(shown).not.toContain(`the reply ${R.listed}`)
    expect(shown).toContain('These are its words on X now.')
    expect(reads.filter(r => r.startsWith('background'))).toEqual([
        `background TweetDetail:${F}:`,
        `background TweetDetail:${F}:c-spam`,
        `background TweetDetail:${F}:c-more`,
        `background TweetDetail:${R.suspended}:`,
        `background TweetDetail:${R.dropped}:`,
        `background TweetDetail:${R.gone}:`,
        `background TweetDetail:${R.hidden}:`,
        `background ModeratedTimeline:${F}:`,
    ])
    // the deleted reply's copy went; the suspended account's stays
    expect(await copiesKept(worker)).toBe(6)
})

test('says a post is missing only once the list has ended, and nothing once all of them load', async ({ context, worker }) => {
    test.setTimeout(60000)
    const { first, later } = answers()
    const view = { shown: [F, ...Object.values(R)], table: first }
    const reads = await routeX(context, view)
    await dev(worker, 'set-local', { me, archive: { on: true, days: 30, resetAt: 0 } })
    const page = await context.newPage()
    await page.goto(PAGE_URL)
    await expect.poll(() => copiesKept(worker), { timeout: 15000 }).toBe(7)
    const words = async () => (await noteNow(page))?.text || ''

    // the first page of a longer list: they may be further down
    view.shown = [F]
    view.table = { ...later, [`TweetDetail:${F}:c-more`]: { errors: [{ message: 'Internal error' }], data: {} } }
    await page.goto(PAGE_URL)
    await expect.poll(words, { timeout: 15000 }).toContain("6 posts you read here haven't loaded yet.")
    // X's error isn't the end of the list
    await page.evaluate(() => window.more('c-more'))
    await page.waitForTimeout(2000)
    expect(await words()).toContain("6 posts you read here haven't loaded yet.")
    // nor is the end of what "Show probable spam" opens; it does show one more
    await page.evaluate(() => window.more('c-spam'))
    await expect.poll(words, { timeout: 10000 }).toContain("5 posts you read here haven't loaded yet.")
    // the list's last page, with one of them on it
    view.table = later
    await page.evaluate(() => window.more('c-more'))
    await expect.poll(words, { timeout: 10000 }).toContain("4 posts you read here aren't in the list now.")

    // nothing hidden: all six load as the page scrolls, and the note goes
    view.table = { ...later, [`TweetDetail:${F}:c-more`]: { data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries', entries: Object.values(R).map(id => thread(reply(id))) }] } } } }
    await page.goto(PAGE_URL)
    await expect.poll(words, { timeout: 15000 }).toContain("6 posts you read here haven't loaded yet.")
    await page.evaluate(() => window.more('c-more'))
    await expect.poll(() => noteNow(page), { timeout: 10000 }).toBeNull()
    // the page asked for all of it: the background read nothing
    expect(reads.filter(r => r.startsWith('background'))).toEqual([])
})

test("X's moves between pages without a load: each post keeps what was read on it, a quick move too, and a return counts afresh", async ({ context, worker }) => {
    test.setTimeout(90000)
    const { first, later } = answers()
    // another post, in a conversation of its own, and a reply to it
    const P = '1900000000000000070'
    const P2 = '1900000000000000071'
    const view = {
        shown: [],
        table: { ...first, [`TweetDetail:${P}:`]: page([single(P, tweet(P, { conv: P, text: 'another post' })), thread(tweet(P2, { replyTo: P, conv: P, text: 'a reply there' }))]) },
    }
    const reads = await routeX(context, view)
    await context.route('https://x.com/home', route => route.fulfill({ status: 200, contentType: 'text/html', body: appPage() }))
    await dev(worker, 'set-local', { me, archive: { on: true, days: 30, resetAt: 0 } })
    const tab = await context.newPage()
    // loaded at x.com/home; every page after is reached without a load
    await tab.goto('https://x.com/home')
    await go(tab, `/writer/status/${F}`, F, articlesOf([F, 'the post'], ...Object.values(R).map(id => [id, `the reply ${id}`])))
    await expect(tab.locator('article')).toHaveCount(7)
    // on to the next post within the second the keeps wait for
    await tab.waitForTimeout(300)
    await go(tab, `/writer/status/${P}`, P, articlesOf([P, 'another post'], [P2, 'a reply there']))
    await expect(tab.locator('article')).toHaveCount(2)
    // F's seven went as the tab left it, then P's two
    await expect.poll(() => copiesKept(worker), { timeout: 15000 }).toBe(9)
    // the background places the tab by its address now, not the one it loaded at
    expect(await tabPlaces(worker)).toEqual([P])

    // home, then back to F, where X no longer shows the replies
    view.table = later
    await go(tab, '/home', null)
    await go(tab, `/writer/status/${F}`, F, articlesOf([F, 'the post']))
    await expect.poll(async () => (await noteNow(tab))?.text || '', { timeout: 15000 }).toContain("6 posts you read here haven't loaded yet.")
    expect(await tabPlaces(worker)).toEqual([F])
    expect(reads.filter(r => r.startsWith('background'))).toEqual([])
})

test('the posts read go when the tab closes, before the second the keeps wait for', async ({ context, worker }) => {
    const { first } = answers()
    await routeX(context, { shown: [F, ...Object.values(R)], table: first })
    await dev(worker, 'set-local', { me, archive: { on: true, days: 30, resetAt: 0 } })
    const tab = await context.newPage()
    await tab.goto(PAGE_URL)
    await expect(tab.locator('article')).toHaveCount(7)
    await tab.waitForTimeout(300)
    await tab.close()
    await expect.poll(() => copiesKept(worker), { timeout: 15000 }).toBe(7)
})

test('the popup turns it on, shows what it keeps, and clears it', async ({ context, worker, extensionId }) => {
    test.setTimeout(90000)
    const { first } = answers()
    await routeX(context, { shown: [F, ...Object.values(R)], table: first })
    await dev(worker, 'set-local', { me })
    const popup = await context.newPage()
    await popup.goto(popupUrl(extensionId))
    const toggle = popup.locator('#archive-on')
    await expect(toggle).not.toBeChecked()
    await toggle.check()
    await expect.poll(async () => (await dev(worker, 'state')).archive.on).toBe(true)
    await popup.locator('#archive-days').selectOption('7')
    await expect.poll(async () => (await dev(worker, 'state')).archive.days).toBe(7)

    const page = await context.newPage()
    await page.goto(PAGE_URL)
    await expect.poll(() => copiesKept(worker), { timeout: 15000 }).toBe(7)

    await popup.reload()
    await expect(popup.locator('#archive')).toContainText('7 copies')
    await popup.getByRole('button', { name: 'Clear saved copies' }).click()
    await expect(popup.locator('#archive')).toContainText("can't be undone")
    await popup.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect.poll(() => copiesKept(worker)).toBe(0)
    expect((await dev(worker, 'state')).archive.on).toBe(true)
})
