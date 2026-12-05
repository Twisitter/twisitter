// One check of other accounts' posts at a time, of either kind: an account
// check (account-check.ts) or the personal archive's "Check them"
// (archive-background.ts). Both read as the user under the same caps, and
// each sets its reads against the cap before it starts, which holds only if
// they don't overlap. Module state: a stopped service worker ends both.

let running: string | null = null

export const checkRunning = (): string | null => running

// False when another check holds it
export function claimCheck(name: string): boolean {
    if (running) return false
    running = name
    return true
}

export function releaseCheck(name: string) {
    if (running === name) running = null
}
