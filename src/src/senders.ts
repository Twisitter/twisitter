// Who sent a message to the background: an x.com tab, or one of the
// extension's own pages, and whether a tab is on the browser's main cookies.

import api from './api'

export const isXTab = (sender: chrome.runtime.MessageSender) =>
    !!sender.tab && /^https:\/\/x\.com\//.test(String(sender.url || sender.tab.url || ''))
export const isOwnPage = (sender: chrome.runtime.MessageSender) => String(sender.url || '').startsWith(api.runtime.getURL(''))

// The extension reads as the user with the browser's main cookies. A private
// window or a Firefox container keeps cookies of its own, so who its pages are
// signed in as says nothing about whose session those reads carry.
export const inMainCookieStore = (tab: chrome.tabs.Tab | undefined): boolean => {
    const store = (tab as { cookieStoreId?: string } | undefined)?.cookieStoreId
    return !!tab && !tab.incognito && (store === undefined || store === 'firefox-default' || store === '0')
}
