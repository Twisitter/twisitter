# Twisitter privacy policy

Last updated 2026-12-04. Twisitter is a browser extension that tells you when X
hides your replies from other people, and, when you ask, whether it hides
another account's. If you turn on "Posts you read", it also keeps a private
copy of the posts you read on X, so it can tell you later which of them a
thread no longer shows. It runs entirely in your browser.

## What it reads, and from where

Twisitter talks to x.com and to nothing else: no analytics, no tracking. The
one thing that ever goes to a server of ours is a problem report, and only when
you send one (see "Problem reports" below).

- **As you**, with your own X login in this browser: your Replies tab, to learn
  about replies you post from X's apps; the replies under a post, to confirm
  that X shows you your own reply; and a reply opened directly, when you add
  one by its link. For a reply your second account wrote, the roles swap: the
  post, its replies, its hidden-replies page and the reply are read as you,
  and as your second account to confirm X shows it to its writer.
- **As your second X account**, if you connect one: a post and its replies
  (including the ones behind "Show probable spam"), the post's hidden-replies
  page, and a reply opened directly. These are the same pages anyone browsing X
  opens.
- **For an account check**, when you ask for one on another account's profile:
  the replies under each post that account answered, the post's hidden-replies
  page, and a reply opened directly. They're read as you, or as your second
  account when you follow, mute or block the account checked. That account's
  Replies tab is read only by X's own page, as you scroll it.
- **For "Check them"**, the button on Twisitter's note under a post, when
  "Posts you read" is on and you click it: the replies under that post
  (including the ones behind "Show probable spam"), its hidden-replies page
  and that of the post its conversation started from, and each post the note
  counts, opened directly (its newest version, if it was edited). They're read
  as you, and only on that click.
- **On x.com pages:** the replies you post there (from X's own answer to the
  page), the replies on another account's Replies tab that you open, the
  account the page is signed in as, and the request settings the page uses;
  and, when "Posts you read" is on, the posts a post's page shows you, from
  X's own answer to that page. It adds a note on replies that X hides from
  others, and, when "Posts you read" is on, under a post whose page no longer
  shows some of the posts you read there.

## What it keeps, and where

Only in your browser's extension storage:

- your X account's id and handle, and whether X is holding it back until it's
  sure a person runs it (X's "Unlock more on X");
- for each reply it watches: the reply's id and date, the id of the post it
  answers, its first 500 characters, and the results of its last 20 checks,
  such as where the reply sat among the others and X's own label for that
  place;
- for another account's Replies tab that you open: that account's id and
  handle, whether you follow, mute or block it and which of your accounts the
  page was signed in as (as X's page says), and the ids and dates of its
  replies to other accounts and of the posts they answer, for six hours, until
  you close the tab, or until the browser restarts;
- for each account check you ask for: each reply's id and date, the ids of the
  post it answers and of its writer, the result, such as "behind Show probable
  spam", and which of your accounts looked, for 30 days; and the latest check's
  progress, with the account it checked, also for 30 days;
- your second account's handle, id and X login cookies, and whether X was
  holding it back when it signed in, if you connect one;
- while that account signs in, a copy of your own X cookies, deleted once
  they're back in your browser;
- the request settings X's pages use, a count of recent reads, the state of
  each account's session, and which replies it has already told you about;
- a diagnostic log for problem reports, its newest 400 lines: when it checked
  and what the checks came to, how X answered its reads, and when a sign-in,
  an account check or an account's trouble began or ended. It has post ids,
  but no account's name or id, no cookies, and nothing your posts say;
- if you turn on "Posts you read", its copies of the posts you read (see the
  next section), its settings, and how much it kept today; and, while it's on,
  which post each x.com tab is on, the posts whose notes it counted, to hold
  those to 200 an hour, and for an hour which posts "Check them" reached on
  each post page, so that "Check again" checks the others first. These go
  when you turn it off or the browser restarts.

## Posts you read (only if you turn it on)

"Posts you read", in Twisitter's popup, is off until you turn it on. While
it's on:

- **What it keeps:** a copy of each post you read on a post's own page on
  x.com (an address with /status/ in it): that post, the posts above it, the
  replies under it, and the posts quoted in them, each once it shows on your
  screen. It keeps none of your own posts, nothing from a private window or a
  Firefox container, nothing while a page is signed in to any account but
  yours or while your second account signs in, and nothing from the home
  timeline, profiles, search, lists, notifications or messages.
- **What a copy holds:** the post's words; who posted it (the account's id,
  handle and display name); the post's id and the ids of its conversation, of
  the post it answers, of its other versions if it was edited, and of the post
  it quotes, with that post's author's handle; its counts (replies, reposts,
  quotes, likes, bookmarks and views) and when it was posted; how many photos,
  videos and GIFs it had and whether it had a poll, but never the pictures or
  videos themselves, their addresses, or anyone's profile picture; and when you
  first and last saw it, your account's id, and the post pages you read it on
  (up to 20).
- **Where:** in the extension's own database in this browser (IndexedDB), not
  in x.com's storage. Copies never leave your browser. A problem report says
  only whether "Posts you read" is on.
- **What it shows:** back on a post's page, a note under the post counts the
  posts you read there that the page doesn't show now. It shows nothing more
  until you click "Check them", which reads as you (see "What it reads"
  above) and shows what X says about each: hidden by the post's author,
  behind "Show probable spam", no longer in the list, from an account X
  suspended, or not on X for you at all. A post still on X shows as X serves
  it in that check, never from your copy. What a check finds isn't stored,
  apart from the deleted posts' ids (see "How long") and, for an hour, which
  posts it reached.
- **How long:** a copy goes once you haven't seen it for the days you choose,
  7, 30 or 90 (30 at first). Past 250 MB, the copies you saw longest ago go
  first. When "Check them" finds a post deleted, or nothing where it was, its
  copy goes, and its id alone is kept for 90 days, so that a copy read before
  then can't come back.
- **Who can see it:** it's a history of what you read on X, kept in this
  browser profile. Anyone who can use this profile can learn from it what you
  read: the notes on X's pages count the posts you read, and the browser's
  developer tools show the copies.
- **Clearing it:** "Clear saved copies" deletes every copy at once. Clearing
  the browser's history doesn't remove them, and a nearly full disk may make
  the browser remove them. Turning "Posts you read" off keeps no more, and the
  copies already kept go when their days are up, or when you clear them.

## Your second account's login

You sign in on X's own login page, so Twisitter never sees your password or
two-factor code. While you sign in, your own X cookies are set aside in your
browser, and they're put back right after. The second account's cookies stay in
the extension. They're sent only to x.com, and only with Twisitter's own
requests.

## Problem reports

"Report a problem" in the popup opens a form on twisitter.com with the version,
your browser, a summary of how things stand and the diagnostic log filled in.
They travel in the page's address after the #, which browsers never send to a
server, and nothing leaves your browser until you send the form. You can leave
them out, and see everything they hold first. On Firefox 140 and later they
come along only if you allow Twisitter's "technical and interaction data",
which Firefox asks you about. They never include your X username, either
account's id, your sessions, or what your posts say. They do include post ids,
which lead to whoever wrote each post, and for your own replies that's you,
unless you tick "Hide post ids".

- **Sent privately**, a report goes to twisitter.com, which runs on
  Cloudflare. It's kept there, and filed as an issue in a private GitHub
  repository only the developer can read (GitHub emails the developer a copy),
  until the developer deletes it. Your X username and email go with it only if
  you type them in. So that no one address, or for IPv6 one network, can send
  more than five reports an hour, twisitter.com counts them by a one-way
  scrambled form of the address, never the address itself, and drops the count
  after two hours.
- **Posted publicly**, a report is a GitHub issue you file yourself, with your
  GitHub account, for anyone to read. The form fills it in, always with post
  ids hidden, and sends nothing to twisitter.com.

## What it never does

It never posts, deletes, likes, follows, blocks or changes settings on X.
Apart from a problem report you send, it sends nothing to anyone but x.com. It
doesn't sell or share data, and has none of yours outside your browser but the
reports you send.

## Removing your data

- **Disconnect** deletes the second account's cookies from the extension. X
  keeps that login session open until you end it in X's settings: Security and
  account access, then Apps and sessions, then Sessions.
- **Forget** removes a reply from the list.
- **Account checks** remove themselves: their results and the latest check's
  progress after 30 days, and what a tab scrolled after six hours, when you
  close the tab, or when the browser restarts. Twisitter clears these at
  least hourly while it runs.
- **Clear saved copies**, under "Posts you read" in the popup, deletes every
  copy of a post you read. Copies also go on their own, once you haven't seen
  them for the days you chose.
- **A private report** you sent: send another one asking for it to be deleted,
  and say when you sent it.
- **Uninstalling** Twisitter deletes everything it kept, the diagnostic log
  included.

## Changes

Changes to this policy will be posted here, with their date.
