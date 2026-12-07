export type Locale = 'en';

/**
 * The product UI is English-only at launch. Adding a language means adding a full
 * message table plus RTL handling in one change, so `Locale` stays narrow: the
 * type makes a half-translated UI impossible.
 */
const MESSAGES: Record<Locale, Record<string, string>> = {
  en: {
    discover: 'Discover',
    likes: 'Likes',
    likesYou: 'Likes You',
    events: 'Events',
    gifts: 'Gifts',
    dailyPicks: 'Daily Picks',
    pauseProfile: 'Pause profile',
    incognito: 'Incognito mode',
    ladiesFirst: 'Ladies first messaging',
    photoBlur: 'Blur extra photos until match',
    blockContacts: 'Block contacts',
    enablePush: 'Enable notifications',
    translate: 'Translate',
    gentleman: 'Gentleman rating',
    sendGift: 'Send gift',
    upgradeGold: 'Upgrade to Gold',
    nearby: 'Nearby',
    chat: 'Chat',
    profile: 'Profile',
    settings: 'Settings',
    pass: 'Pass',
    like: 'Like',
    sendDateRequest: 'Send Date Request',
    dateRequestSent: 'Date Request sent',
    giftSent: 'Gift sent',
    subscription: 'Subscription',
    cancelSubscription: 'Cancel subscription',
    upgradePlatinum: 'Upgrade to Platinum',
    language: 'Language',
    notifications: 'Notifications',
    privacyControls: 'Privacy controls',
    refresh: 'Refresh',
    noMoreProfiles: 'No more profiles nearby',
    chatPlaceholder: 'Type something sweet…',
    chatConnecting: 'Connecting…',
    chatLadiesFirst: 'Waiting for her to message first…',
    chatEmptyHint: 'Send the first message to break the ice',
  },
};

export function t(locale: Locale, key: string): string {
  return MESSAGES[locale]?.[key] ?? MESSAGES.en[key] ?? key;
}
