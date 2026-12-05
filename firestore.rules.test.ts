// Dirty Dozen Security Rule Verification Spec for SuryaBaffet.id
// Verifies schema bounds and authorization constraints declared in firebase-blueprint.json & firestore.rules.

export const DIRTY_DOZEN_CASES = [
  { name: 'Unauthenticated read/write', auth: null, path: '/users/u1/trades/t1', expected: 'PERMISSION_DENIED' },
  { name: 'Cross-user PII get', auth: { uid: 'u2', email_verified: true }, path: '/users/u1', expected: 'PERMISSION_DENIED' },
  { name: 'Cross-user trade list', auth: { uid: 'u2', email_verified: true }, path: '/users/u1/trades', expected: 'PERMISSION_DENIED' },
  { name: 'UID spoofing on trade create', auth: { uid: 'u1', email_verified: true }, payload: { uid: 'u2' }, expected: 'PERMISSION_DENIED' },
  { name: 'Unverified email write', auth: { uid: 'u1', email_verified: false }, path: '/users/u1/trades/t1', expected: 'PERMISSION_DENIED' },
  { name: 'Shadow ghost field on profile', auth: { uid: 'u1', email_verified: true }, payload: { isAdmin: true }, expected: 'PERMISSION_DENIED' },
  { name: 'Orphan subcollection write without parent user doc', auth: { uid: 'u1', email_verified: true }, parentExists: false, expected: 'PERMISSION_DENIED' },
  { name: 'ID poisoning >128 chars or slashes', auth: { uid: 'u1', email_verified: true }, tradeId: 'a'.repeat(200), expected: 'PERMISSION_DENIED' },
  { name: 'Client forged createdAt timestamp', auth: { uid: 'u1', email_verified: true }, payload: { createdAt: 'manual' }, expected: 'PERMISSION_DENIED' },
  { name: 'Mutate immutable uid/createdAt on update', auth: { uid: 'u1', email_verified: true }, action: 'update', payload: { uid: 'u2' }, expected: 'PERMISSION_DENIED' },
  { name: 'Invalid direction or negative target', auth: { uid: 'u1', email_verified: true }, payload: { direction: 'Long', dailyTarget: -10 }, expected: 'PERMISSION_DENIED' },
  { name: 'Notes exceeding 2000 characters', auth: { uid: 'u1', email_verified: true }, payload: { notes: 'x'.repeat(2500) }, expected: 'PERMISSION_DENIED' },
] as const;
