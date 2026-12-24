// "Report a problem" in the popup, or on its page in a tab. The background
// opens the form (report.ts); here is whether the report's details may go
// along, which Firefox asks people, and where it asks them.
import api from './api'

// Twisitter's page with nothing but a button that asks (popup.ts)
const REPORT_PAGE = 'src/popup.html#report'

// Whether the browser lets a report's details go. Firefox asks people about
// "technical and interaction data" (the manifest's optional data_collection),
// and the details are that, so they go only with a yes. `request` asks: once
// it has a yes, Firefox answers without asking, and after a no it asks again
// on the next click. `contains` only looks for a yes. A Firefox from before
// that setting (115 to 139) refuses the data_collection key: it has nothing to
// ask, so the details go, and the form shows all of them and sends nothing
// until the person does.
async function detailsAllowed(how: 'request' | 'contains'): Promise<boolean> {
    if (__BUILT_FOR__ !== 'firefox') return true
    try {
        return (await (api.permissions as any)[how]({ data_collection: ['technicalAndInteraction'] })) === true
    } catch (e) {
        return /data_collection/.test(String((e as Error)?.message || e))
    }
}

const openForm = (details: boolean): Promise<void> => api.runtime.sendMessage({ action: 'open-report', details })

// One at a time: a click while the last one still opens its page (a double
// click), or while Firefox's question is open, joins it. Otherwise Firefox
// would ask twice.
let opening: Promise<void> | undefined
const once = (open: () => Promise<void>): Promise<void> => (opening ??= open().finally(() => (opening = undefined)))

// Asks, then opens the form. Call it first in the click: Firefox asks only
// while the click still counts as the person's own action, so the request goes
// out before anything here waits.
export const askThenReport = (): Promise<void> => once(async () => openForm(await detailsAllowed('request')))

// "Report a problem". In a tab it asks. The toolbar's popup never does, as
// answering Firefox's question can close it, and the form that was to open
// next goes with it. On Windows the question even comes up behind the popup
// (Mozilla's bug 1798454). So the popup only looks for a yes, and without one
// opens Twisitter's page at a button that asks, as nothing closes a tab.
export async function reportProblem(): Promise<void> {
    const popups = api.extension.getViews({ type: 'popup' })
    if (!popups.length) return askThenReport()
    await once(async () => {
        if (await detailsAllowed('contains')) await openForm(true)
        else await api.tabs.create({ url: api.runtime.getURL(REPORT_PAGE) })
    })
    // Firefox leaves the popup open, in front of the page that opened
    for (const popup of popups) popup.close()
}
