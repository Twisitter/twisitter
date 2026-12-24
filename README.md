# Twisitter

A browser extension (Chrome, Edge, Firefox) that tells X users when their
replies are shown to them as normal but hidden from everyone else.

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/twisitter/ppjakiaiidpddnadelgjdpmpjopggjbn)
or [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/twisitter/). When a store doesn't
offer it, or not its newest version yet, the
[latest release](https://github.com/Twisitter/twisitter/releases/latest) has the same files the
stores got: [firefox.xpi](https://github.com/Twisitter/twisitter/releases/latest/download/firefox.xpi) and
[chrome.zip](https://github.com/Twisitter/twisitter/releases/latest/download/chrome.zip), links that always download the latest
release's files. [INSTALL.md](INSTALL.md) has the steps.

X can file a reply under "Show probable spam", leave it out of a post's reply
list altogether, or let the post's author hide it. The reply's writer is never
told. In the first two cases they still see the reply where they left it, and
in all three their own Replies tab shows it as normal. Twisitter compares the
writer's view with a second X account's view and reports when they differ, and
why.

## What it reports

For each reply it watches, the check reads, as the second account:

1. the parent post's reply list in **Relevant** order, following "Show probable
   spam" (`ShowMoreThreads`) cursors and a few pages of more replies: up to
   four pages of the list (X puts the button on the page after the last
   replies) and two pages behind the button. Recent order leaves the
   probable-spam replies out entirely, so it isn't used;
2. if the reply isn't there, `<post>/hidden` (`ModeratedTimeline`), the replies
   the post's author hid;
3. if it isn't there either, the reply opened directly.

Then, for any reply the second account doesn't see listed, the parent's list
as the author, to tell "hidden from others" from "gone for everyone".

| State | Others see | Reported |
|---|---|---|
| listed | the reply under the post | no |
| probable spam | it only after clicking "Show probable spam", Relevant order only | yes |
| missing | it in no list, though it opens from a direct link | yes |
| hidden by the post's author | it only on the post's hidden-replies page | yes (the writer is never told) |
| unavailable | "This Post is unavailable" | yes, if its author still sees it |
| deleted | nothing, its author included | no |

Two of X's own signals ride along when X sends them:

- **X's label for the reply's place in the list.** Each reply in a thread
  carries `conversationSection`: `HighQuality` in the main list and
  `LowQuality` behind "Show probable spam" (seen 2026-11-14). The check records
  it beside what the list showed and notes a mismatch, but the list decides.
- **The author's access flag.** Each tweet's user record carries
  `has_graduated_access`, false while X holds an account back until it's sure
  a person runs it ("Unlock more on X"). When it's false for the reply's
  author, the result names it as a likely reason.

Each result also places the reply among the replies the second account saw:
its rank, whether that part of the list was read to its end, X's own count of
the post's replies, and where it would sit by likes, reposts and replies or by
date. That comes from the pages the check reads anyway. Each reply keeps its
last 20 finished checks, so a change such as "missing, then Probable spam an
hour later" shows in the popup. And since every x.com page carries the
signed-in account's `has_graduated_access`, the popup says when X was holding
the second account back as it signed in: what it sees may then differ from
what most people see.

The popup puts the hidden replies first, each with one sentence on what others
see, and the rest of this under "How it was checked". The number on the icon
counts the replies found hidden since the popup was last open.

It doesn't look at reach in other people's feeds: there's nothing to compare
that against.

## Checking another account

On another account's profile, the popup offers "Check @name's replies". It
covers the newest 20 of that account's replies to other accounts that the user
has scrolled past on its Replies tab. X's own page reads the tab, and the page
hook passes those answers on, so listing them costs no read. Each reply is then
checked in its parent's reply list as above, as the user: to another account's
replies, the user is already "others". When X's answer says the user follows,
mutes or blocks the account, the user's view isn't an outsider's, so the second
account reads instead, if one is connected. Without one, a follow is checked
anyway with a caveat, and a mute or block isn't checked.

There's no writer's view, so the check can't say what the writer sees, or tell
a deleted reply from one X keeps from everyone ("couldn't say"). Replies in the
account's own threads are left out. One check per click, never repeated in the
background. A click within the hour reads nothing it already read, so a check
stopped by the read limit goes on where it stopped. Results are kept 30 days, as
ids, states and times, and a reply X hides gets the same note on x.com's pages
as the user's own.

## Posts you read

Off until the user turns it on in the popup. On, a post's page
(`x.com/<name>/status/<id>`) keeps a private copy of each post it shows the
user: the post, the posts above it, the replies under it and the posts quoted
in them, each once its article shows the post on screen. The page hook passes
X's own `TweetDetail` answers on, so keeping copies costs no read. Copies live
in the background's own IndexedDB (`src/src/archive-store.ts`), never in
x.com's storage, and never leave the browser. A copy holds the text, the
author's id, handle and name, the post's ids, counts and time, and media as
counts, never the media. Never kept: the user's own posts (Twisitter already
watches those), private windows and Firefox containers, pages signed in to
another account, and anything while a second account signs in.

Back on a post's page, a note under the post counts the posts the user read
there that aren't on the page now: direct replies, and the post, the posts
above it and their quotes where X shows a notice or nothing. X loads a long
list page by page, so while there's more to load the note says only that the
replies "haven't loaded yet". Once X's page has asked for all of it (the last
answer adds nothing), it says they "aren't in the list now", and when they
have all loaded it goes. Another reply order is a list of its own. The page reports what it shows, which a page script
could fake, so the count only decides whether the note appears and what it
counts; it never puts a post's text on screen.

"Check them", a person's click in the note, reads as the user
(`src/src/archive-check.ts`): at most 10 posts and 20 reads a click, one check
at a time with the account check (`src/src/busy.ts`), under the same read cap,
and none with fewer than 20 reads left under it. The posts a check on that
post reached in the last hour go last, so "Check again" gets to the others.

1. The post's reply list, read as the reply check reads it, "Show probable
   spam" included, finds the replies still listed or folded away.
2. Each post left is opened directly, by its newest version if it was edited.
   Deleted, empty or unavailable: "isn't on X for you now", and the copy goes
   when X says deleted or shows nothing. A mute or block says so, without the
   text, as do an account X suspended and X's mark for a post withheld in some
   countries. A record Twisitter can't read says nothing, and its copy stays.
3. Live direct replies still missing are looked for on the post's
   hidden-replies page, and on the conversation's first post's, two pages
   each, by any of their versions: "Hidden by the post's author" (or "the
   first post's author"). Otherwise "Not in the list now", or "Not in the first
   pages X lists" when the list was cut short. A hidden list that goes on past
   the pages read says nothing.

The results come as one note: the hidden posts first, then the others with
words, then a sentence that counts the rest. A post still on X shows as X
serves it in that check, never from the copy: the page sent the copies, and a
script in the page could have changed them. So a post from an account X
suspended shows no words. What a check finds isn't kept, apart from the ids of
the posts X says are deleted (90 days, so a late keep can't bring one back)
and, for an hour, which posts it reached. A copy goes once unseen for 7, 30 or
90 days (the user's choice), past 250 MB oldest first, or at "Clear saved
copies".

## Reporting a problem

"Report a problem", at the foot of the popup, opens the form at
twisitter.com/feedback with the version, the browser, a status summary and the
diagnostic log filled in (`src/src/report.ts`). Nothing leaves the machine
until the person sends the form, and the extension itself makes no request for
it. On Firefox the details are Mozilla's "technical and interaction data",
declared optional in the manifest: on Firefox 140 and later the click asks
Firefox for it first (`permissions.request`), and a no opens the form without
them. Firefox 115 to 139 have no such setting, so the details go.

Answering that question can close the popup before it opens the form, and on
Windows the question comes up behind the popup
([Mozilla's bug 1798454](https://bugzilla.mozilla.org/show_bug.cgi?id=1798454)).
So the popup never asks (`src/src/report-button.ts`). It only looks for a yes
(`permissions.contains`), and without one opens its page in a tab at `#report`,
whose button asks.

The details stay out of the form's address, which the browser's history keeps
and Chrome uploads when the history is synced. On Chrome and Edge the form's
page asks the extension for them, and gets them once, within five minutes of
the click. `externally_connectable` in the manifest lets that page ask and no
other, and it gets nothing else. A copy loaded from a folder has an id the page
can't know, so its form opens at `/feedback#from=<that id>`. Firefox lets no
page ask an extension, so there the details are in the link's `#fragment`,
which never goes to the server. Firefox's history keeps no address over 2,000
characters (`browser.history.maxUrlLength`), and `reportUrl` makes every link
longer than that.

- The log (`src/src/diaglog.ts`) is a line per round that found something,
  changed or stopped early, per sign-in, account check and change in an
  account's trouble, and one line per quiet hour with its counts: rounds,
  routine checks by state, reads by account and kind, and answers that weren't
  ok. It keeps 400 lines. Post ids go in as `#<id>`; no account's name or id,
  no cookies, and nothing a post says.
- On the form, the person can leave the details out, or hide the post ids
  behind stand-ins. **Send privately** posts to twisitter.com's Worker, which
  keeps the report and files it as an issue in a private repository.
  **Post publicly on GitHub** opens this repository's issue form, filled in
  with the ids always hidden, and the log copied to the clipboard.

## How it works

- **Capture.** A page hook (`src/src/inject.ts`, in the page's own world) reads
  the page's `CreateTweet` answers, so replies posted on x.com are watched at
  once. The background also reads the user's Replies tab
  (`UserRepliesTimeline`) every half hour, for replies posted from X's phone
  apps. A reply can be added by its link too.
- **First run.** The user's own account comes from an x.com page, so at
  install Twisitter adds its scripts to the x.com tabs already open (browsers
  load content scripts only into pages opened later). Step 1 of the welcome
  page can open x.com in a background tab, leaving the welcome page in front.
  Signed out, X sends that tab from `/home` to its front page; step 1 then asks
  the user to sign in there, and brings the welcome page back once a page says
  who they are (`src/src/setup.ts`).
- **The second account.** The user signs in to it on X's own login page. The
  user's own X cookies are set aside first and put back after; the second
  account's cookies stay in the extension and ride only on the extension's own
  marked GET requests, through a declarativeNetRequest session rule (Chrome,
  Edge) or a blocking webRequest listener (Firefox). Those requests omit the
  browser's cookies, so X's answers can't touch the user's session. The
  sign-in counts as done when X sets its session cookie (`auth_token`). Only
  then does the extension touch the login tab, loading `x.com/home` there,
  whose page says who signed in. It never reads the login pages' addresses:
  X changes them. If that cookie were ever renamed, "I've signed in" in the
  popup still finishes the sign-in once the user confirms. When a sign-in
  ends, the login tab leaves X before any cookie changes, so no X page keeps
  talking to X mid-change. Twisitter then checks that the user's own login
  came back, and says so if it didn't. A sign-in as the user's own account by
  mistake keeps that fresh sign-in rather than the one saved at the start,
  which X may have ended.
- **Only ordinary reads.** The second account opens posts and their replies
  (including "Show probable spam"), a post's hidden-replies page and replies
  opened directly: what anyone browsing X opens. An account check and "Check
  them" open the same pages, as the user. No searches. Who is signed in comes from x.com's own
  pages, not from extra requests.
- **Pace.** A reply is checked about two minutes after it's seen, then at an
  hour, six hours, a day, three days, a week, two weeks and a month. A check
  that stops early (X asks for a pause, an error) tries again in a quarter
  hour, then half as often each time, and leaves the last answer standing
  meanwhile. A reply that was missing for its author too waits while the
  author's view can't be read. Reads as the user wait while a second account
  signs in. One reply per five-minute round; reads go one at a time, 2.5 s
  apart, at most 60 per 15 minutes per account (X allows 300 `TweetDetail`
  reads per 15 minutes). The Replies tab adds replies from the last 30 days;
  older ones come in by link. An account check stops before it would pass 60
  reads per 15 minutes as the user, or 30 as the second account, which leaves
  the rounds the rest. So does "Check them", which also won't start with fewer
  than 20 left.
- **Learning X's client.** X changes GraphQL queryIds and feature flags with
  each web client. The page hook sends the ones the page uses; the defaults in
  `src/src/x-api.ts` are from 2026-11-14.

Everything stays in the browser: the user's own sessions and X's own
endpoints. The one exception is a problem report the user sends (Reporting a
problem, above).

## Develop

Yarn 4 with a 7-day age gate on new packages (`.yarnrc.yml`), no install
scripts.

```bash
node .yarn/releases/yarn-4.14.1.cjs install
```

```bash
yarn typecheck && yarn test        # unit tests on recorded X answers
yarn build-chrome-e2e && yarn test:e2e   # a dev build in Chromium, X answered by routes
```

The e2e tests have their own build folder, `dist-chrome-e2e`, so they never
rebuild a `dist-*-dev` folder loaded in a browser. `yarn preflight` runs all
four commands.

`tests/fixtures` holds recorded X answers, scrubbed in the page before they
were saved (`scripts/scrub-x.cjs`): every id is replaced, names and text are
stand-ins, and only the fields the extension reads are kept.

Dev builds (`dist-*-dev`, `dist-chrome-e2e`) add a transport probe and a dev bridge an x.com tab
can drive (`window.postMessage({ source: 'twisitter-dev', cmd, args })`).
Production builds leave both out.

Firefox runs no automated test here; try a build by hand: in Firefox, open
`about:debugging`, then This Firefox, Load Temporary Add-on, and pick
`dist-firefox-dev/manifest.json`. Check that a reply posted on x.com shows in the
popup, that connecting a second account brings your own login back, and that
Check now gives a result. Then check a report, on Windows if you can: in
`about:addons`, turn off Twisitter's "technical and interaction data" and press
Report a problem in the popup. A page opens whose button brings Firefox's
question, and the form opens after Deny, without the log, and after Allow, with
it. After that, the popup opens the form at once.

`PRIVACY.md` is the privacy policy's text, and `STORE_PRIVACY.txt` holds the
answers for the stores' privacy forms.

## Store builds

With Node 26.13.1 (`.nvmrc`), after the install above:

```bash
yarn build-chrome    # dist-chrome and chrome.zip, for Chrome and Edge
yarn build-firefox   # dist-firefox and firefox.zip
yarn source-zip      # source.zip: the committed tree, for Firefox's reviewers
```

The production build is minified, with no source maps. Build from a clean
checkout of the commit `source.zip` comes from, so the two match.

## Publishing

A store's first version goes in by hand, in its dashboard, because that's where
the listing is made: the description, screenshots (`graphics/`), privacy
answers (`STORE_PRIVACY.txt`), the privacy policy URL, and for Firefox the
source. After that, these upload new versions, and keep the description, the
pictures and the privacy answers there as in the files:

```bash
yarn publish:all        # Chrome, then Firefox (--cancel-review: see below)
yarn publish:dry        # rehearse that: all of it but the uploads
yarn publish:chrome     # one store
yarn publish:firefox
yarn publish:firefox:text   # Firefox's description and pictures only, no new version
yarn publish:login      # sign in, once, to the Chrome that fills in the dashboard
yarn publish:forms      # compare the dashboard with the files (--save fills it in)
yarn publish:release    # the version's GitHub release (publish:all runs it last)
yarn publish:log        # what went to which store, when, and what failed
yarn refresh:chrome     # mint a new Chrome refresh token into .env
```

Copy `.env.example` to `.env` and fill it in: the Chrome Web Store item id and
an OAuth client with a refresh token, and Firefox Add-ons API keys. `.env` is
gitignored.

Each publish:

- stops before anything runs when VERSION HISTORY has no entry for the
  manifest's version, the extension's files have uncommitted changes, or Node
  isn't the version `.nvmrc` names (Mozilla's reviewers rebuild with it);
- makes sure the logins it needs still work, and in a terminal offers to renew
  one that ran out;
- runs `yarn preflight` (a rerun skips it once it has passed for this code),
  then `yarn install --immutable` and a fresh production build for each store,
  without `DIST_DIR`, and stops if a file changes while it builds;
- for Chrome, uploads `chrome.zip`, puts the description, the pictures and the
  privacy answers in the dashboard (the API can set none of them), checks that
  Google kept them, then submits. It puts them in with the Chrome you signed in to
  with `yarn publish:login`. Without that, it waits while you do, or stops before
  submitting when it isn't run in a terminal;
- for Firefox, submits `dist-firefox` with `source.zip` (a `git archive` of
  the commit built) through `web-ext`, then sets the description and the pictures;
- takes the pictures `shared.json` names (`listingPictures`: the icon, the promo
  tiles and the screenshots), and changes only those a store doesn't show yet;
- when Chrome is still reviewing an older version, asks whether to cancel that
  review, or leaves Chrome out. `--cancel-review` cancels it without asking;
- records each store that took the version in `.publish-status.json`
  (gitignored), so a rerun after a failure publishes only to the stores still
  missing it, and refuses other code under a version a store already has;
- appends what it did to `.publish-log.jsonl` (gitignored), which
  `yarn publish:log` prints;
- once every store has the version, makes its GitHub release, which
  [INSTALL.md](INSTALL.md) points to: the `chrome.zip` Chrome took (kept in
  `release-files/`, gitignored) and `firefox.xpi`, the package Mozilla signed,
  downloaded from AMO. It tags the commit the stores got on GitHub's main,
  pushing it there first when it isn't there yet: that commit alone, never
  forced, and only when your main has it and the push is a fast-forward of
  GitHub's main. Otherwise it says why it didn't push, and after your push,
  `yarn publish:release` makes the release (`--dry-run` shows it without
  making it). It runs `gh`, signed in to an account that can write to the
  repo, and `git push` to origin. The release is the latest at once, while
  Chrome may still be reviewing the version. If a store refuses it, pull it
  back: `gh release edit v<version> --prerelease` (GitHub never makes a
  pre-release the latest), or delete the release.

Edge isn't scripted: upload `chrome.zip` in its dashboard.

The publish scripts (`scripts/publishing/`, `scripts/lib/env.mjs`) are synced
copies, with this extension's settings in `shared.json`. A test fails if one is
edited here.
