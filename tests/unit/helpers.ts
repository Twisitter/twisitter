import fs from 'fs'
import type { Read } from '../../src/src/check'
import type { XAnswer } from '../../src/src/x-api'

// A recorded X answer, scrubbed (tests/fixtures; scripts/scrub-x.cjs)
export const fixture = (name: string): any =>
    JSON.parse(fs.readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))

export const ok = (json: any): XAnswer => ({ status: 200, json })

// The ids the scrubber kept named
export const IDS = {
    // a 2022 post by an institution, and a reply its author sees listed but no
    // one else does (the "missing entirely" case)
    missingParent: '1000000000000000001',
    missingReply: '1000000000000000002',
    // a post whose three direct replies everyone sees
    listedParent: '1000000000000000011',
    listedReply: '1900000000000000006',
    // a reply deleted by its author
    deletedReply: '1000000000000000021',
    viewerUser: '200000001',
    authorUser: '200000002',
}

// A reader that answers from a table keyed "<operation>:<focal or root
// id>:<cursor>", and records what it was asked
export function fakeRead(routes: Record<string, XAnswer | (() => XAnswer)>) {
    const calls: string[] = []
    const read: Read = async (name, variables: any) => {
        const key = `${name}:${variables.focalTweetId || variables.rootTweetId || variables.userId || ''}:${variables.cursor || ''}`
        calls.push(key)
        const route = routes[key]
        if (route === undefined) throw new Error(`no recorded answer for ${key}`)
        return typeof route === 'function' ? route() : route
    }
    return { read, calls }
}

// --- X's answers built the way X lays them out, for posts the recordings
// don't hold (the personal archive's tests) ---

export const CREATED = 'Mon Jan 05 12:00:00 +0000 2026'
export const WRITER = '200000005'
export interface TweetOpts {
    replyTo?: string
    conv?: string
    user?: string
    handle?: string
    text?: string
    // the reader's relation to the author, as X sends it (relationship_perspectives)
    rel?: object
    edits?: string[]
    legacy?: object
    extra?: object
    userExtra?: object
}
export const xTweet = (id: string, o: TweetOpts = {}) => ({
    __typename: 'Tweet',
    rest_id: id,
    core: {
        user_results: {
            result: {
                __typename: 'User',
                rest_id: o.user ?? WRITER,
                core: { screen_name: o.handle ?? 'writer', name: 'A Writer' },
                ...(o.rel ? { relationship_perspectives: o.rel } : {}),
                ...o.userExtra,
            },
        },
    },
    legacy: {
        full_text: o.text ?? `words of ${id}`,
        created_at: CREATED,
        conversation_id_str: o.conv ?? o.replyTo ?? id,
        ...(o.replyTo ? { in_reply_to_status_id_str: o.replyTo } : {}),
        reply_count: 1,
        retweet_count: 2,
        favorite_count: 3,
        ...o.legacy,
    },
    ...(o.edits ? { edit_control: { edit_tweet_ids: o.edits } } : {}),
    ...o.extra,
})
// A post's own entry (tweet-<id>), and a reply thread's module
export const tweetEntry = (result: any, id = result.rest_id) => ({
    entryId: `tweet-${id}`,
    content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: { result } } },
})
export const threadEntry = (...results: any[]) => ({
    entryId: `conversationthread-${results[0].rest_id}`,
    content: {
        entryType: 'TimelineTimelineModule',
        items: results.map(r => ({ entryId: `conversationthread-${results[0].rest_id}-tweet-${r.rest_id}`, item: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: r } } } })),
    },
})
// A TweetDetail answer, and a ModeratedTimeline one (<post>/hidden)
export const detailAnswer = (...entries: any[]) => ({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries', entries }] } } })
export const hiddenAnswer = (results: any[], cursor?: string) => ({
    data: {
        tweet: {
            result: {
                __typename: 'Tweet',
                timeline_response: {
                    timeline: {
                        instructions: [
                            {
                                type: 'TimelineAddEntries',
                                entries: [
                                    ...results.map(r => tweetEntry(r)),
                                    ...(cursor ? [{ entryId: `cursor-bottom-${cursor}`, content: { entryType: 'TimelineTimelineCursor', value: cursor, cursorType: 'Bottom' } }] : []),
                                ],
                            },
                        ],
                    },
                },
            },
        },
    },
})
