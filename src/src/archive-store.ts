// The personal archive's store: copies of the posts the user read on X's post
// pages, in the background's own IndexedDB. A content script's IndexedDB
// would be x.com's, which X's own scripts can read. Three stores, written
// together in one transaction:
// - copies, by post id, found by the post pages they were read on and by when
//   they were last seen;
// - takenDown, the bare ids of copies dropped because X said the post is
//   deleted, or showed nothing where it was: a late keep from a read before
//   then can't bring one back;
// - totals, one record with the copies' count and bytes, so the cap and the
//   usage line add nothing up. Sizes are the records' JSON in UTF-8: rough.

import { isNewer, sizeOf, type PageCopy, type PostRecord, type Role } from './archive-copy'

const DB_NAME = 'twisitter-archive'
const COPIES = 'copies'
const TAKEN_DOWN = 'takenDown'
const TOTALS = 'totals'
const BY_PAGE = 'page'
const BY_LAST_SEEN = 'lastSeen'
const BY_AT = 'at'
const TOTALS_KEY = 'all'
const DAY = 24 * 60 * 60 * 1000
// the post pages a copy remembers it was read on, newest first
export const MAX_PAGES = 20
// a dropped copy's id is kept this long
export const TAKEN_DOWN_DAYS = 90

export interface Copy extends PostRecord {
    // when it was first kept, and last seen on screen
    keptAt: number
    lastSeen: number
    // the account that read it (the user's account id)
    readerId: string
    // the post pages it was read on, and where it sat on each, newest first
    pages: Array<{ post: string; role: Role }>
    // the same pages' ids, for the index
    pageIds: string[]
    bytes: number
}

interface Totals {
    key: string
    count: number
    bytes: number
}

const request = <T>(r: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })

let opened: Promise<IDBDatabase> | undefined
const open = (): Promise<IDBDatabase> => {
    if (opened) return opened
    const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(DB_NAME, 1)
        r.onupgradeneeded = () => {
            const copies = r.result.createObjectStore(COPIES, { keyPath: 'id' })
            copies.createIndex(BY_PAGE, 'pageIds', { multiEntry: true })
            copies.createIndex(BY_LAST_SEEN, 'lastSeen')
            r.result.createObjectStore(TAKEN_DOWN, { keyPath: 'id' }).createIndex(BY_AT, 'at')
            r.result.createObjectStore(TOTALS, { keyPath: 'key' })
        }
        r.onsuccess = () => {
            r.result.onversionchange = () => closeArchiveStore()
            // closed under it (the extension's data cleared, a failed write on
            // disk): the next transaction opens it again
            r.result.onclose = () => {
                if (opened === opening) opened = undefined
            }
            resolve(r.result)
        }
        r.onerror = () => reject(r.error)
    }).catch(e => {
        if (opened === opening) opened = undefined
        throw e
    })
    opened = opening
    return opening
}

export const closeArchiveStore = () => {
    const was = opened
    opened = undefined
    was?.then(db => db.close()).catch(() => {})
}

// A connection closing before its close event says so: once more, with a new one
const transaction = async (mode: IDBTransactionMode) => {
    try {
        return (await open()).transaction([COPIES, TAKEN_DOWN, TOTALS], mode)
    } catch (e) {
        if ((e as Error)?.name !== 'InvalidStateError') throw e
        closeArchiveStore()
        return (await open()).transaction([COPIES, TAKEN_DOWN, TOTALS], mode)
    }
}

interface Stores {
    copies: IDBObjectStore
    takenDown: IDBObjectStore
    totals: IDBObjectStore
}

// One transaction over the stores. It ends when run's last request does, so
// run awaits only this store's requests.
const inTransaction = async <T>(mode: IDBTransactionMode, run: (s: Stores) => Promise<T>): Promise<T> => {
    const tx = await transaction(mode)
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error || new Error('aborted'))
    })
    let result: T
    try {
        result = await run({ copies: tx.objectStore(COPIES), takenDown: tx.objectStore(TAKEN_DOWN), totals: tx.objectStore(TOTALS) })
    } catch (e) {
        try {
            tx.abort()
        } catch {
            /* already over */
        }
        await done.catch(() => {})
        // a write that failed (a full disk) ended it: that's the cause, not
        // the AbortError a later request got
        throw tx.error || e
    }
    await done
    return result
}

// Each record a cursor walks, until visit returns false
const walk = (r: IDBRequest<IDBCursorWithValue | null>, visit: (cursor: IDBCursorWithValue) => boolean | void) =>
    new Promise<void>((resolve, reject) => {
        r.onsuccess = () => {
            const cursor = r.result
            if (!cursor || visit(cursor) === false) resolve()
            else cursor.continue()
        }
        r.onerror = () => reject(r.error)
    })

// The copies added up as they stand in this transaction
const addUp = async (s: Stores): Promise<Totals> => {
    const totals: Totals = { key: TOTALS_KEY, count: 0, bytes: 0 }
    await walk(s.copies.openCursor(), cursor => {
        totals.count++
        totals.bytes += (cursor.value as Copy).bytes || 0
    })
    return totals
}
// The totals as stored, or added up when there are none
const readTotals = async (s: Stores): Promise<Totals> => ((await request(s.totals.get(TOTALS_KEY))) as Totals | undefined) || addUp(s)
// After this transaction's changes: the stored totals moved by them, or, with
// none stored, the copies added up, which already hold them
const changeTotals = async (s: Stores, count: number, bytes: number) => {
    if (!count && !bytes) return
    const stored: Totals | undefined = await request(s.totals.get(TOTALS_KEY))
    const t = stored ? { count: stored.count + count, bytes: stored.bytes + bytes } : await addUp(s)
    s.totals.put({ key: TOTALS_KEY, count: Math.max(0, t.count), bytes: Math.max(0, t.bytes) })
}

const postFields = (p: PostRecord): PostRecord => ({
    id: p.id,
    conversationId: p.conversationId,
    ...(p.inReplyTo ? { inReplyTo: p.inReplyTo } : {}),
    ...(p.quotedId ? { quotedId: p.quotedId } : {}),
    ...(p.quotedScreenName ? { quotedScreenName: p.quotedScreenName } : {}),
    ...(p.editIds ? { editIds: p.editIds } : {}),
    authorId: p.authorId,
    screenName: p.screenName,
    name: p.name,
    text: p.text,
    ...(p.media ? { media: p.media } : {}),
    counts: p.counts,
    createdAt: p.createdAt,
})

const mergePages = (...lists: Array<Array<{ post: string; role: Role }>>) => {
    const out: Array<{ post: string; role: Role }> = []
    for (const list of lists) for (const p of list) if (!out.some(o => o.post === p.post)) out.push(p)
    return out.slice(0, MAX_PAGES)
}

// What one page sent, already checked (archive-copy.ts cleanCopy, inChain),
// read on `post`'s page by `readerId`. A later read overwrites the words and
// keeps when it was first kept. A newer version of an edited post replaces
// the older one's copy; an older version never replaces a newer one. A
// version list comes from the page, so only a copy by the same author in the
// same conversation counts as another version, each once. A post
// whose copy was dropped comes back only from a read after the drop. Returns
// how many it kept and the bytes it added.
export const keepCopies = (copies: PageCopy[], post: string, readerId: string): Promise<{ kept: number; bytes: number }> =>
    inTransaction('readwrite', async s => {
        let kept = 0
        let count = 0
        let bytes = 0
        for (const c of copies) {
            const taken: { id: string; at: number } | undefined = await request(s.takenDown.get(c.id))
            if (taken && c.seen <= taken.at) continue
            if (taken) s.takenDown.delete(c.id)
            // the post's other versions: a newer one kept stands, older ones go
            const others: Copy[] = []
            for (const e of new Set(c.editIds || [])) {
                if (e === c.id) continue
                const other: Copy | undefined = await request(s.copies.get(e))
                if (other && other.authorId === c.authorId && other.conversationId === c.conversationId) others.push(other)
            }
            if (others.some(o => isNewer(o.id, c.id))) continue
            let carried: Array<{ post: string; role: Role }> = []
            let carriedKeptAt = Infinity
            for (const other of others) {
                carried = mergePages(carried, other.pages)
                carriedKeptAt = Math.min(carriedKeptAt, other.keptAt)
                s.copies.delete(other.id)
                count--
                bytes -= other.bytes || 0
            }
            const was: Copy | undefined = await request(s.copies.get(c.id))
            const fresh = !was || c.seen >= was.lastSeen
            const pages = mergePages([{ post, role: c.role }], was?.pages || [], carried)
            const record: Copy = {
                ...postFields(fresh ? c : was!),
                keptAt: Math.min(was?.keptAt ?? c.seen, c.seen, carriedKeptAt),
                lastSeen: Math.max(was?.lastSeen ?? 0, c.seen),
                readerId: fresh ? readerId : was!.readerId,
                pages,
                pageIds: pages.map(p => p.post),
                bytes: 0,
            }
            record.bytes = sizeOf(record)
            s.copies.put(record)
            count += was ? 0 : 1
            bytes += record.bytes - (was?.bytes || 0)
            kept++
        }
        await changeTotals(s, count, bytes)
        return { kept, bytes: Math.max(0, bytes) }
    })

// The copies read on a post's page
export const copiesOnPage = (post: string): Promise<Copy[]> =>
    inTransaction('readonly', async s => (await request(s.copies.index(BY_PAGE).getAll(post))) as Copy[])

// Copies X says are gone for good (deleted, or nothing where they were): they
// go, and their ids are kept a while so a late keep can't bring them back
export const dropCopies = (ids: string[], now: number): Promise<number> =>
    inTransaction('readwrite', async s => {
        let dropped = 0
        let bytes = 0
        for (const id of new Set(ids)) {
            const was: Copy | undefined = await request(s.copies.get(id))
            s.takenDown.put({ id, at: now })
            if (!was) continue
            s.copies.delete(id)
            dropped++
            bytes += was.bytes || 0
        }
        await changeTotals(s, -dropped, -bytes)
        return dropped
    })

// How many copies there are (counted, so the popup's Clear shows whenever
// there's one), and their size
export const archiveUsage = (): Promise<{ copies: number; bytes: number }> =>
    inTransaction('readonly', async s => {
        const t = await readTotals(s)
        const copies: number = await request(s.copies.count())
        return { copies, bytes: copies ? t.bytes : 0 }
    })

export const clearArchive = (): Promise<void> =>
    inTransaction('readwrite', async s => {
        s.copies.clear()
        s.takenDown.clear()
        s.totals.clear()
    })

// Copies not seen for `days` go, then the longest unseen until the rest fit
// in capBytes; dropped ids past their time go too
export const pruneArchive = (days: number, capBytes: number, now: number) =>
    inTransaction('readwrite', async s => {
        let byAge = 0
        let bySize = 0
        let bytes = 0
        // the totals before anything goes
        const totals = await readTotals(s)
        await walk(s.copies.index(BY_LAST_SEEN).openCursor(IDBKeyRange.upperBound(now - days * DAY, true)), cursor => {
            bytes += (cursor.value as Copy).bytes || 0
            cursor.delete()
            byAge++
        })
        let left = Math.max(0, totals.bytes - bytes)
        let count = Math.max(0, totals.count - byAge)
        if (left > capBytes)
            await walk(s.copies.index(BY_LAST_SEEN).openCursor(), cursor => {
                left -= (cursor.value as Copy).bytes || 0
                count--
                cursor.delete()
                bySize++
                return left > capBytes
            })
        s.totals.put({ key: TOTALS_KEY, count: Math.max(0, count), bytes: Math.max(0, left) })
        await walk(s.takenDown.index(BY_AT).openCursor(IDBKeyRange.upperBound(now - TAKEN_DOWN_DAYS * DAY, true)), cursor => {
            cursor.delete()
        })
        return { byAge, bySize }
    })
