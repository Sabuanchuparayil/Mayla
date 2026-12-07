/**
 * Signup asks one question about intent, in three plain choices. Each maps onto
 * the existing relationship-goal enum, so matching and the profile editor keep
 * working on the richer set people can pick later.
 */
export const INTENT_OPTIONS = [
  { value: 'MARRIAGE', label: 'Marriage-minded', description: 'I want to meet someone to build a life with' },
  { value: 'RELATIONSHIP', label: 'Long-term', description: 'Looking for something serious and lasting' },
  { value: 'RATHER_NOT_SAY', label: 'Still figuring it out', description: 'Open to see where it goes' },
] as const;
