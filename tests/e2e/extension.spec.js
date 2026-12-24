import { dev, expect, fakeXPage, fixture, IDS, popupUrl, signedInAs, signInEnded, test } from './fixtures.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const second = {
    screenName: 'viewer',
    userId: IDS.viewerUser,
    token: TOKEN,
    cookies: [
        { name: 'auth_token', value: 'second-session', domain: '.x.com', path: '/', secure: true, httpOnly: true, hostOnly: false },
        { name: 'ct0', value: 'second-csrf', domain: '.x.com', path: '/', secure: true, httpOnly: false, hostOnly: false },
    ],
    connectedAt: Date.now(),
}
const me = { userId: IDS.authorUser, screenName: 'author', at: Date.now() }

// A watched reply whose last check came to `state`, or with none yet
const watched = (id, state, extra = {}) => ({
    id,
    parentId: '1000000000000000099',
    authorId: IDS.authorUser,
    screenName: 'author',
    text: `the reply ${id}`,
    capturedAt: Date.now() - 86400000,
    source: 'posted',
    nextCheckAt: Date.now() + 3600000,
    checks: state ? 1 : 0,
    ...(state ? { last: { state, authorSees: state === 'missing' || undefined, reads: 3, detail: '', at: Date.now() - 20000, viewer: '@viewer' } } : {}),
    ...extra,
})

// Answers for X's API by operation and focal id, from the recorded fixtures;
// "user <key>" for one that only the user's own account gets
async function routeX(context, table, seen = []) {
    await context.route(/^https:\/\/x\.com\/i\/api\/graphql\//, async route => {
        const url = new URL(route.request().url())
        const op = url.pathname.split('/').pop()
        const v = JSON.parse(url.searchParams.get('variables') || '{}')
        const key = `${op}:${v.focalTweetId || v.rootTweetId || v.userId || ''}:${v.cursor || ''}`
        const headers = await route.request().allHeaders()
        const marked = url.searchParams.get('tw_as') === TOKEN
        seen.push({ key, marked, cookie: headers.cookie || '', csrf: headers['x-csrf-token'] || '' })
        const body = (!marked && table[`user ${key}`]) || table[key]
        if (body === undefined) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"errors":[{"message":"no route"}]}' })
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    return seen
}

test('popup without an X session invites a sign-in and a second account', async ({ context, extensionId }) => {
    await routeX(context, {})
    const page = await context.newPage()
    await page.goto(popupUrl(extensionId))
    await expect(page.getByRole('heading', { name: 'Twisitter' })).toBeVisible()
    // step 1: x.com opens in a background tab and says who's signed in (setup.spec.js)
    await expect(page.getByRole('button', { name: 'Open x.com' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect a second account' })).toBeDisabled()
})

test('a check as the second account: a reply listed only for its author shows as missing for others', async ({ context, worker, extensionId }) => {
    const seen = await routeX(context, {
        [`TweetDetail:${IDS.missingParent}:`]: fixture('missing_parent_page1'),
        [`TweetDetail:${IDS.missingParent}:cursor-1`]: fixture('missing_parent_bottom'),
        [`ModeratedTimeline:${IDS.missingParent}:`]: fixture('hidden_empty'),
        [`TweetDetail:${IDS.missingReply}:`]: fixture('missing_reply_direct'),
        // its author sees it in the list
        [`user TweetDetail:${IDS.missingParent}:`]: fixture('author_view_parent'),
    })
    await dev(worker, 'set-local', {
        me,
        second_account: second,
        tracked: {
            [IDS.missingReply]: {
                id: IDS.missingReply,
                parentId: IDS.missingParent,
                authorId: IDS.authorUser,
                screenName: 'author',
                text: 'a reply only its author sees',
                capturedAt: Date.now(),
                source: 'link',
                nextCheckAt: 0,
                checks: 0,
            },
        },
    })
    // the header rule follows the stored account (set when it's stored, and
    // put back by a read if the browser dropped it)
    const report = await dev(worker, 'tick', { only: IDS.missingReply })
    expect(report.checked).toEqual([expect.objectContaining({ id: IDS.missingReply, state: 'missing' })])

    // only reads X's own pages make: the post and its replies, its hidden
    // replies, the reply opened directly (no searches, no "who am I")
    expect(new Set(seen.map(s => s.key.split(':')[0]))).toEqual(new Set(['TweetDetail', 'ModeratedTimeline']))
    // every read as the second account carried its marker and its CSRF value
    const asSecond = seen.filter(s => s.marked)
    expect(asSecond.length).toBeGreaterThanOrEqual(4)
    expect(asSecond.every(s => s.csrf === 'second-csrf')).toBe(true)
    // the session rule that puts its cookies on those reads
    const rules = await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules())
    expect(rules).toEqual([
        expect.objectContaining({
            action: expect.objectContaining({ requestHeaders: [{ header: 'cookie', operation: 'set', value: 'auth_token=second-session; ct0=second-csrf' }] }),
            condition: expect.objectContaining({ tabIds: [-1], requestMethods: ['get'] }),
        }),
    ])

    // the icon counts it until the popup has shown it
    const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}))
    expect(await badge()).toBe('1')
    const page = await context.newPage()
    await page.goto(popupUrl(extensionId))
    await expect(page.getByRole('heading', { name: 'Your reply is hidden' })).toBeVisible()
    await expect(page.getByText('Missing for others')).toBeVisible()
    await expect(page.getByText(/@viewer doesn't see it under the post at all/)).toBeVisible()
    await expect(page.getByText('You are @author. Checks run as @viewer')).toBeVisible()
    await expect.poll(badge).toBe('')
})

test('the page hook catches a posted reply and learns the queryIds the page uses', async ({ context, worker, extensionId }) => {
    const created = fixture('missing_reply_direct').data.threaded_conversation_with_injections_v2.instructions[1].entries[1].content.itemContent.tweet_results.result
    await context.route('https://x.com/compose', route =>
        route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: fakeXPage({
                script: `
                addEventListener('load', () => setTimeout(() => {
                    const get = new XMLHttpRequest()
                    get.open('GET', '/i/api/graphql/NEWqueryId123/TweetDetail?variables=' + encodeURIComponent(JSON.stringify({ focalTweetId: '1' })) + '&features=' + encodeURIComponent(JSON.stringify({ a_flag: true })))
                    get.setRequestHeader('authorization', 'Bearer AAAAAAAAAAAAAAAAAAAAAPageBearer0000000000000000000000000000000000')
                    get.send()
                    const post = new XMLHttpRequest()
                    post.open('POST', '/i/api/graphql/someQuery/CreateTweet')
                    post.setRequestHeader('content-type', 'application/json')
                    post.send(JSON.stringify({ variables: { tweet_text: 'hello', reply: { in_reply_to_tweet_id: '${IDS.missingParent}' } } }))
                }, 300))`,
            }),
        }),
    )
    await context.route(/^https:\/\/x\.com\/i\/api\/graphql\//, route => {
        const op = new URL(route.request().url()).pathname.split('/').pop()
        if (op === 'CreateTweet') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { create_tweet: { tweet_results: { result: created } } } }) })
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' })
    })
    const page = await context.newPage()
    await page.goto('https://x.com/compose')
    await expect(page.locator('html')).toHaveAttribute('data-twisitter', /^dev /)
    await expect.poll(async () => (await dev(worker, 'state')).tracked.map(t => t.id), { timeout: 10000 }).toContain(IDS.missingReply)
    const ops = await worker.evaluate(() => chrome.storage.local.get('ops'))
    expect(ops.ops.TweetDetail).toEqual({ queryId: 'NEWqueryId123', features: { a_flag: true } })
    const state = await dev(worker, 'state')
    expect(state.tracked[0]).toMatchObject({ id: IDS.missingReply, parentId: IDS.missingParent, source: 'posted', authorId: IDS.authorUser })
    // the author of a posted reply is who the page is signed in as
    expect(state.me).toMatchObject({ userId: IDS.authorUser, screenName: 'author' })

    const popup = await context.newPage()
    await popup.goto(popupUrl(extensionId))
    await expect(popup.getByText('1 of your replies is waiting for a second account.')).toBeVisible()
})

test('the in-page note marks a reply X hides from others', async ({ context, worker }) => {
    await dev(worker, 'set-local', {
        tracked: {
            [IDS.missingReply]: {
                id: IDS.missingReply,
                parentId: IDS.missingParent,
                authorId: IDS.authorUser,
                capturedAt: Date.now(),
                source: 'posted',
                nextCheckAt: Date.now() + 3600000,
                checks: 1,
                last: { state: 'probable_spam', section: 'Probable spam', authorSees: true, reads: 3, detail: '', at: Date.now(), viewer: '@viewer' },
            },
        },
    })
    await context.route('https://x.com/poster/status/' + IDS.missingParent, route =>
        route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: fakeXPage({
                articles: [
                    { user: 'poster', id: IDS.missingParent, text: 'the post' },
                    { user: 'author', id: IDS.missingReply, text: 'my reply' },
                    { user: 'someone', id: '1900000000000000077', text: 'another reply' },
                ],
            }),
        }),
    )
    await context.route(/^https:\/\/x\.com\/i\/api\//, route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' }))
    const page = await context.newPage()
    await page.goto('https://x.com/poster/status/' + IDS.missingParent)
    const note = page.locator('.twisitter-note')
    await expect(note).toHaveCount(1)
    await expect(note).toContainText('Behind "Show probable spam"')
    await expect(note).toContainText('@viewer sees it only after clicking "Show probable spam"')
    // on the right article
    await expect(page.locator('article', { has: note })).toContainText('my reply')
})

test('an x.com page tells the extension who the user is', async ({ context, worker, extensionId }) => {
    await context.route('https://x.com/home', route =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fakeXPage({ head: signedInAs(IDS.authorUser, 'author') }) }),
    )
    await context.route(/^https:\/\/x\.com\/i\/api\//, route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' }))
    const page = await context.newPage()
    await page.goto('https://x.com/home')
    await expect.poll(async () => (await dev(worker, 'state')).me?.screenName, { timeout: 10000 }).toBe('author')
    const popup = await context.newPage()
    await popup.goto(popupUrl(extensionId))
    await expect(popup.getByText('@author')).toBeVisible()
    await expect(popup.getByRole('button', { name: 'Connect a second account' })).toBeEnabled()
})

test('a message from the page can’t pass itself off as another kind', async ({ context, worker }) => {
    await context.route('https://x.com/home', route =>
        route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: fakeXPage({
                head: signedInAs(IDS.authorUser, 'author'),
                // a script in the page: a type the content script passes on,
                // with an action of its own beside it
                script: `addEventListener('load', () => setTimeout(() => window.postMessage({ source: 'twisitter-page', type: 'learned-op', action: 'page-user', userId: '999', screenName: 'mallory' }, location.origin), 300))`,
            }),
        }),
    )
    await context.route(/^https:\/\/x\.com\/i\/api\//, route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' }))
    const page = await context.newPage()
    await page.goto('https://x.com/home')
    await expect.poll(async () => (await dev(worker, 'state')).me?.screenName, { timeout: 10000 }).toBe('author')
    // time for the page's own message to arrive and be handled
    await page.waitForTimeout(1500)
    expect((await dev(worker, 'state')).me).toMatchObject({ userId: IDS.authorUser, screenName: 'author' })
})

const TYPED = 'https://x.com/someone/status/12'
// the popup's reply-link field shows once both accounts are known
const bothAccounts = { me, second_account: second }

test('the popup leaves a field alone while someone types in it', async ({ context, worker, extensionId }) => {
    await dev(worker, 'set-local', bothAccounts)
    const page = await context.newPage()
    await page.goto(popupUrl(extensionId))
    // a focus change from here on would mean the field was redrawn under the typing
    await page.evaluate(() => document.addEventListener('focusin', () => window.focusChanges++))
    for (const label of ['Link to a reply', 'Post for the probe']) {
        const field = page.getByLabel(label)
        await field.fill(TYPED)
        await page.evaluate(() => (window.focusChanges = 0))
        // the popup redraws every 4 seconds
        await page.waitForTimeout(4500)
        await expect(field).toHaveValue(TYPED)
        await expect(field).toBeFocused()
        expect(await page.evaluate(() => window.focusChanges)).toBe(0)
    }
})

test('the popup’s fields share one look', async ({ context, worker, extensionId }) => {
    await dev(worker, 'set-local', bothAccounts)
    const page = await context.newPage()
    await page.goto(popupUrl(extensionId))
    const look = field =>
        field.evaluate(f => {
            const s = getComputedStyle(f)
            return { background: s.backgroundColor, color: s.color, border: s.borderTopColor, radius: s.borderTopLeftRadius, padding: s.paddingLeft, grow: s.flexGrow }
        })
    expect(await look(page.getByLabel('Post for the probe'))).toEqual(await look(page.getByLabel('Link to a reply')))
})

test('a field keeps its focus, caret and text when its part of the popup changes', async ({ context, worker, extensionId }) => {
    await dev(worker, 'set-local', bothAccounts)
    const page = await context.newPage()
    await page.goto(popupUrl(extensionId))
    // the reply-link field, when a check ends and the parts above it change
    const link = page.getByLabel('Link to a reply')
    await link.fill(TYPED)
    await link.press('ArrowLeft')
    await dev(worker, 'set-local', { tracked: { 1: watched('1', 'listed') } })
    await expect(page.getByText('Last check just now')).toBeVisible({ timeout: 10000 })
    await expect(link).toBeFocused()
    await expect(link).toHaveValue(TYPED)
    expect(await link.evaluate(f => [f.selectionStart, f.selectionEnd])).toEqual([TYPED.length - 1, TYPED.length - 1])
    // the probe field, when the probe's answer shows below it (with no X
    // session here, the probe answers at once without reading X)
    const post = page.getByLabel('Post for the probe')
    await post.fill('12345678')
    await post.press('Enter')
    await expect(page.locator('pre.dev')).toContainText('skipped')
    await expect(post).toBeFocused()
    await expect(post).toHaveValue('12345678')
})

test('connecting a second account saves its cookies and puts the user’s own back', async ({ context, worker }) => {
    const cookie = (name, value) => ({ name, value, domain: '.x.com', path: '/', secure: true, httpOnly: name === 'auth_token', sameSite: 'None' })
    await context.route('https://x.com/i/flow/login', route => route.fulfill({ status: 200, contentType: 'text/html', body: fakeXPage({}) }))
    // after the sign-in, X's next page is signed in as the second account
    await context.route('https://x.com/home', route =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fakeXPage({ head: signedInAs(IDS.viewerUser, 'viewer') }) }),
    )
    await context.route(/^https:\/\/x\.com\/i\/api\//, route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' }))
    await context.addCookies([cookie('auth_token', 'main-session'), cookie('ct0', 'main-csrf')])
    await dev(worker, 'set-local', { me: { userId: IDS.authorUser, screenName: 'author', at: Date.now() } })

    expect(await dev(worker, 'connect-start')).toEqual({ ok: true })
    // the tab the extension opened on X's login page (not its welcome tab)
    const loginTab = () => context.pages().find(p => p.url() === 'https://x.com/i/flow/login')
    await expect.poll(loginTab, { timeout: 10000 }).toBeTruthy()
    const tab = loginTab()
    // the user's own session is out of the browser while the second account signs in
    expect((await context.cookies('https://x.com')).map(c => c.name)).not.toContain('auth_token')

    // the sign-in: X sets the second account's cookies, and its next page loads
    await context.addCookies([cookie('auth_token', 'second-session'), cookie('ct0', 'second-csrf')])
    await tab.goto('https://x.com/home')
    await tab.waitForURL(/\/src\/popup\.html#connected$/, { timeout: 10000 })
    await signInEnded(worker)

    expect((await dev(worker, 'state')).second).toMatchObject({ screenName: 'viewer', userId: IDS.viewerUser })
    const { second_account: saved } = await worker.evaluate(() => chrome.storage.local.get('second_account'))
    expect(Object.fromEntries(saved.cookies.map(c => [c.name, c.value]))).toEqual({ auth_token: 'second-session', ct0: 'second-csrf' })
    // the user's own login is back in the browser
    const back = Object.fromEntries((await context.cookies('https://x.com')).map(c => [c.name, c.value]))
    expect(back).toEqual({ auth_token: 'main-session', ct0: 'main-csrf' })
    // and the second account's cookies ride only on the extension's marked reads
    const rules = await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules())
    expect(rules[0].action.requestHeaders[0].value).toBe('auth_token=second-session; ct0=second-csrf')
})

// A second account's sign-in under way: X's login page in the tab the
// extension opened, and X's /home signed in as the second account
async function signingIn(context, worker) {
    await context.route('https://x.com/i/flow/login', route => route.fulfill({ status: 200, contentType: 'text/html', body: fakeXPage({}) }))
    await context.route('https://x.com/home', route =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fakeXPage({ head: signedInAs(IDS.viewerUser, 'viewer') }) }),
    )
    await context.route(/^https:\/\/x\.com\/i\/api\//, route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' }))
    await dev(worker, 'set-local', { me: { userId: IDS.authorUser, screenName: 'author', at: Date.now() } })
    expect(await dev(worker, 'connect-start')).toEqual({ ok: true })
    const loginTab = () => context.pages().find(p => p.url() === 'https://x.com/i/flow/login')
    await expect.poll(loginTab, { timeout: 10000 }).toBeTruthy()
    return loginTab()
}

test('the sign-in tab is left alone wherever X’s login flow goes, and finishes once X’s session cookie appears', async ({ context, worker }) => {
    const cookie = (name, value) => ({ name, value, domain: '.x.com', path: '/', secure: true, httpOnly: name === 'auth_token', sameSite: 'None' })
    const tab = await signingIn(context, worker)
    // X moves its login page on without a page load (seen 2026-11-15), and its
    // code steps do the same. No address is a signal, /home included: a reload
    // keyed to them started every sign-in over.
    await tab.evaluate(() => {
        window.stillThisPage = true
        history.pushState({}, '', '/i/jf/onboarding/web?mode=login')
    })
    await tab.waitForTimeout(3000)
    await tab.evaluate(() => history.pushState({}, '', '/home'))
    // past the 4 s the old address rule waited before reloading
    await tab.waitForTimeout(5500)
    expect(await tab.evaluate(() => window.stillThisPage)).toBe(true)

    // the sign-in goes through: X sets its session cookie, and only then does
    // the tab load a page, which says who signed in
    await context.addCookies([cookie('auth_token', 'second-session'), cookie('ct0', 'second-csrf')])
    await tab.waitForURL(/\/src\/popup\.html#connected$/, { timeout: 15000 })
    await signInEnded(worker)
    expect((await dev(worker, 'state')).second).toMatchObject({ screenName: 'viewer', userId: IDS.viewerUser })
})

test('signing in as the user’s own account by mistake keeps that fresh sign-in, and connects nothing', async ({ context, worker }) => {
    const cookie = (name, value) => ({ name, value, domain: '.x.com', path: '/', secure: true, httpOnly: name === 'auth_token', sameSite: 'None' })
    await context.route('https://x.com/i/flow/login', route => route.fulfill({ status: 200, contentType: 'text/html', body: fakeXPage({}) }))
    // X's next page is signed in as the user again
    await context.route('https://x.com/home', route =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fakeXPage({ head: signedInAs(IDS.authorUser, 'author') }) }),
    )
    await context.route(/^https:\/\/x\.com\/i\/api\//, route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{}}' }))
    // the user's session, plus X's account switcher (its other signed-in accounts)
    await context.addCookies([cookie('auth_token', 'main-session'), cookie('ct0', 'main-csrf'), cookie('auth_multi', 'other-accounts')])
    await dev(worker, 'set-local', { me: { userId: IDS.authorUser, screenName: 'author', at: Date.now() } })
    expect(await dev(worker, 'connect-start')).toEqual({ ok: true })
    const loginTab = () => context.pages().find(p => p.url() === 'https://x.com/i/flow/login')
    await expect.poll(loginTab, { timeout: 10000 }).toBeTruthy()

    // the user signs in again, as themselves: a fresh session of their own
    await context.addCookies([cookie('auth_token', 'fresh-session'), cookie('ct0', 'fresh-csrf')])
    await loginTab().waitForURL(/\/src\/popup\.html#connected$/, { timeout: 15000 })
    await signInEnded(worker)
    const state = await dev(worker, 'state')
    expect(state.second).toBeFalsy()
    expect(state.connectResult).toMatchObject({ ok: false, error: 'same_account' })
    // that fresh sign-in stays (the one saved at the start may be one X has
    // ended), and the account switcher comes back
    const jar = Object.fromEntries((await context.cookies('https://x.com')).map(c => [c.name, c.value]))
    expect(jar).toMatchObject({ auth_token: 'fresh-session', ct0: 'fresh-csrf', auth_multi: 'other-accounts' })
})

test('“I’ve signed in” asks first when X’s session cookie isn’t there, then finishes from X’s page all the same', async ({ context, worker, extensionId }) => {
    const tab = await signingIn(context, worker)
    const popup = await context.newPage()
    await popup.goto(popupUrl(extensionId))
    // no session cookie (as if X had renamed it): the login page must not be lost to an early click
    await popup.getByRole('button', { name: "I've signed in" }).click()
    await expect(popup.getByText("Twisitter doesn't see a finished sign-in yet.")).toBeVisible()
    await expect(tab).toHaveURL('https://x.com/i/flow/login')
    // the user's word: X already shows the account
    await popup.getByRole('button', { name: 'Load it anyway' }).click()
    await tab.waitForURL(/\/src\/popup\.html#connected$/, { timeout: 15000 })
    await signInEnded(worker)
    expect((await dev(worker, 'state')).second).toMatchObject({ screenName: 'viewer', userId: IDS.viewerUser })
})

test('the welcome page explains the two steps and ticks off what’s done', async ({ context, worker, extensionId }) => {
    await dev(worker, 'set-local', { me: { userId: IDS.authorUser, screenName: 'author', at: Date.now() } })
    const page = await context.newPage()
    await page.goto(popupUrl(extensionId) + '#welcome')
    await expect(page.getByRole('heading', { name: 'Welcome to Twisitter' })).toBeVisible()
    const steps = page.locator('.steps li')
    await expect(steps).toHaveCount(2)
    await expect(steps.nth(0)).toHaveClass(/done/)
    await expect(steps.nth(0)).toContainText('You are @author')
    await expect(steps.nth(1)).not.toHaveClass(/done/)
    await expect(page.getByRole('button', { name: 'Connect a second account' })).toBeEnabled()
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })
})

// --- the popup as people meet it: Chrome cuts it off at 600 px ---

// The popup at a toolbar popup's width, without the parts only a dev build has
async function toolbarPopup(context, extensionId) {
    const page = await context.newPage()
    await page.setViewportSize({ width: 380, height: 600 })
    await page.goto(popupUrl(extensionId))
    await page.addStyleTag({ content: '[data-part=dev] { display: none }' })
    await expect(page.locator('footer')).toBeVisible()
    return page
}
const heightOf = page => page.evaluate(() => document.body.scrollHeight)
const twelve = Object.fromEntries(Array.from({ length: 12 }, (_, i) => String(1900000000000000200 + i * 1000)).map((id, i) => [id, watched(id, i ? 'listed' : 'missing')]))

test('the popup fits: for a new user, and with a hidden reply first and the rest folded', async ({ context, worker, extensionId }) => {
    let page = await toolbarPopup(context, extensionId)
    await expect(page.getByRole('heading', { name: 'Two steps to start' })).toBeVisible()
    // what's missing without a second account, and what works all the same
    await expect(page.getByText("Without a second account, Twisitter can't tell which of your replies are hidden.")).toBeVisible()
    expect(await heightOf(page)).toBeLessThanOrEqual(600)
    await page.close()

    await dev(worker, 'set-local', { ...bothAccounts, tracked: twelve })
    page = await toolbarPopup(context, extensionId)
    await expect(page.getByRole('heading', { name: '1 of your 12 replies is hidden' })).toBeVisible()
    await expect(page.locator('li.reply:visible')).toHaveCount(1)
    await expect(page.locator('li.reply:visible')).toContainText('Missing for others')
    expect(await heightOf(page)).toBeLessThanOrEqual(600)
})

// Every state here fits, and says that checks run by themselves only while they
// do: with a second account connected whose sign-in X takes, and no sign-in open
test('whatever state it’s in, the popup fits, and promises checks only while they run', async ({ context, worker, extensionId }) => {
    const ids = Object.keys(twelve)
    const some = (...states) => Object.fromEntries(states.map((state, i) => [ids[i], watched(ids[i], state)]))
    const waiting = some(undefined, undefined)
    // missing for its author too, which is no finding
    const same = some('missing')
    same[ids[0]].last.authorSees = false
    const now = Date.now()
    const paused = { state: 'rate_limited', at: now, until: now + 12 * 60000 }
    const signedOut = { state: 'signed_out', at: now }
    const connecting = { started: now, main: [], mainUserId: me.userId, tabId: 999999 }
    const copies = { archive: { on: true, days: 30, resetAt: 0 } }
    const states = [
        ['a new user', {}],
        ['x.com open for step 1', { setup_tab: { tabId: 999999, state: 'opening', at: now } }],
        ['signed out of x.com at step 1', { setup_tab: { tabId: 999999, state: 'signed_out', at: now } }],
        ['step 1 done', { me }],
        ['step 1 done, replies waiting', { me, tracked: waiting }],
        ['no replies yet', bothAccounts, true],
        ['replies waiting', { ...bothAccounts, tracked: waiting }, true],
        ['one hidden', { ...bothAccounts, tracked: twelve }, true],
        ['one that couldn’t be checked', { ...bothAccounts, tracked: some('unknown') }, true],
        ['one the same for its author, one waiting', { ...bothAccounts, tracked: { ...waiting, ...same } }, true],
        ['copies kept', { ...bothAccounts, ...copies, tracked: twelve }, true],
        ['no replies, the second account paused', { ...bothAccounts, second_status: paused }],
        ['replies waiting, the second account paused', { ...bothAccounts, second_status: paused, tracked: waiting }],
        ['one hidden, the second account paused', { ...bothAccounts, second_status: paused, tracked: twelve }],
        ['no replies, the second account signed out', { ...bothAccounts, second_status: signedOut }],
        ['replies waiting, the second account signed out', { ...bothAccounts, second_status: signedOut, tracked: waiting }],
        ['one hidden, the second account signed out', { ...bothAccounts, second_status: signedOut, tracked: twelve }],
        ['one that couldn’t be checked, the second account signed out', { ...bothAccounts, second_status: signedOut, tracked: some('unknown') }],
        ['one that couldn’t be checked, the second account disconnected', { me, tracked: some('unknown') }],
        ['one hidden, the user signed out', { ...bothAccounts, user_status: signedOut, tracked: twelve }, true],
        ['one hidden, the user paused', { ...bothAccounts, user_status: paused, tracked: twelve }, true],
        ['a sign-in that failed', { me, connect_result: { ok: false, error: 'same_account', t: now } }],
        ['no replies, connecting again', { ...bothAccounts, connect_pending: connecting }],
        ['one hidden, connecting again', { ...bothAccounts, connect_pending: connecting, tracked: twelve }],
    ]
    const page = await toolbarPopup(context, extensionId)
    for (const [name, local, runs = false] of states) {
        await worker.evaluate(async all => {
            await chrome.storage.local.clear()
            await chrome.storage.local.set(all)
        }, local)
        await page.reload()
        await page.addStyleTag({ content: '[data-part=dev] { display: none }' })
        await expect(page.locator('footer')).toBeVisible()
        expect([name, (await heightOf(page)) <= 600]).toEqual([name, true])
        expect([name, await page.getByRole('button', { name: 'Check now' }).count()]).toEqual([name, runs ? 1 : 0])
        // folded text counts too
        const text = await page.evaluate(() => document.body.textContent)
        const promise = text.match(/one every 5 minutes|get their first check|again by itself/)?.[0]
        if (!runs) expect([name, promise]).toEqual([name, undefined])
        else if (!/hidden|copies|same/.test(name)) expect([name, !!promise]).toEqual([name, true])
    }
})

test('a fold the user opened stays open while the popup redraws', async ({ context, worker, extensionId }) => {
    await dev(worker, 'set-local', { ...bothAccounts, tracked: twelve })
    const page = await toolbarPopup(context, extensionId)
    const rest = page.locator('summary', { hasText: '11 others show normally' })
    await rest.click()
    await expect(page.locator('li.reply:visible')).toHaveCount(12)
    // its part changes: one more is hidden
    const other = Object.keys(twelve)[5]
    await dev(worker, 'set-local', { tracked: { ...twelve, [other]: watched(other, 'missing') } })
    await expect(page.getByRole('heading', { name: '2 of your 12 replies are hidden' })).toBeVisible({ timeout: 10000 })
    await expect(page.locator('summary', { hasText: '10 others show normally' })).toBeFocused()
    await expect(page.locator('li.reply:visible')).toHaveCount(12)
})

test('a link that can’t be checked says why under the box, in words', async ({ context, worker, extensionId }) => {
    // the user's own reply, watched already, and a post that's no reply
    await routeX(context, { [`TweetDetail:${IDS.listedParent}:`]: fixture('listed_thread') })
    await dev(worker, 'set-local', bothAccounts)
    const page = await toolbarPopup(context, extensionId)
    const link = page.getByLabel('Link to a reply')
    const under = page.locator('[data-part=link] .answer')
    await link.fill('https://x.com/author')
    await link.press('Enter')
    await expect(under).toHaveText("That isn't a link to a reply. Open the reply itself, then copy its link.")
    // what was typed stays, to be fixed
    await expect(link).toHaveValue('https://x.com/author')
    await link.fill(`https://x.com/author/status/${IDS.listedParent}`)
    await link.press('Enter')
    await expect(under).toHaveText('That link is a post, not a reply. Twisitter checks replies.', { timeout: 10000 })
})

test('"Check now" says what came of it, and a pause says when it ends instead', async ({ context, worker, extensionId }) => {
    test.setTimeout(60000)
    await routeX(context, {
        [`TweetDetail:${IDS.missingParent}:`]: fixture('missing_parent_page1'),
        [`TweetDetail:${IDS.missingParent}:cursor-1`]: fixture('missing_parent_bottom'),
        [`ModeratedTimeline:${IDS.missingParent}:`]: fixture('hidden_empty'),
        [`TweetDetail:${IDS.missingReply}:`]: fixture('missing_reply_direct'),
        [`user TweetDetail:${IDS.missingParent}:`]: fixture('author_view_parent'),
    })
    await dev(worker, 'set-local', { ...bothAccounts, tracked: { [IDS.missingReply]: watched(IDS.missingReply, 'listed', { parentId: IDS.missingParent, nextCheckAt: 0 }) } })
    const page = await toolbarPopup(context, extensionId)
    await expect(page.getByRole('heading', { name: "Your reply isn't hidden" })).toBeVisible()
    await page.getByRole('button', { name: 'Check now' }).click()
    await expect(page.locator('.notice', { hasText: "Checked: it's hidden." })).toBeVisible({ timeout: 40000 })
    await expect(page.getByRole('heading', { name: 'Your reply is hidden' })).toBeVisible()

    const until = Date.now() + 7 * 60000
    await dev(worker, 'set-local', { second_status: { state: 'rate_limited', at: Date.now(), until } })
    await page.reload()
    const clock = await page.evaluate(t => new Date(Math.ceil(t / 60000) * 60000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), until)
    await expect(page.getByText(`X asked for a pause. Checks go on at about ${clock}, by themselves.`)).toBeVisible()
    await expect(page.getByRole('button', { name: /^Check/ })).toHaveCount(1) // the link box's, which waits its turn
})
