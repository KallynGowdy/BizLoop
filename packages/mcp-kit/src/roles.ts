/** Who can change what. Everyone with a role can read everything. */

export type Group = 'finance' | 'marketing';

/** The groups of tools that each role can change things with. */
const CAN_CHANGE = {
  owner: ['finance', 'marketing'],
  accountant: ['finance'],
  marketing: ['marketing'],
  'read-only': [],
} as const satisfies Record<string, readonly Group[]>;

export type Role = keyof typeof CAN_CHANGE;

export function canChange(role: Role, group: Group): boolean {
  return (CAN_CHANGE[role] as readonly Group[]).includes(group);
}

/**
 * Reads the `ROLES` secret: JSON with a role for each email. A mistake anywhere in it is an
 * error, so that nobody ends up with a role by accident.
 */
export function parseRoles(json: string): Map<string, Role> {
  let given: unknown;
  try {
    given = JSON.parse(json);
  } catch {
    // Reported below.
  }
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    throw new Error('ROLES must be JSON like {"someone@example.com": "owner"}');
  }
  const roles = new Map<string, Role>();
  for (const [written, role] of Object.entries(given)) {
    const email = written.trim().toLowerCase();
    if (!email.includes('@')) throw new Error('ROLES has a name that is not an email');
    if (roles.has(email)) throw new Error('ROLES has the same email twice');
    if (typeof role !== 'string' || !Object.hasOwn(CAN_CHANGE, role)) {
      throw new Error(`ROLES has an unknown role. Use ${Object.keys(CAN_CHANGE).join(', ')}`);
    }
    roles.set(email, role as Role);
  }
  return roles;
}
