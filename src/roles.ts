/**
 * Who can do what. A person's role is the most they can do. An app that they connect gets
 * the part of it that they choose on the authorization page.
 */

/** Each area has its own tools and permissions. */
export const AREAS = { ledger: 'Ledger', 'google-ads': 'Google Ads' } as const;
export type Area = keyof typeof AREAS;
export type Level = 'none' | 'read' | 'write';
export type Access = Record<Area, Level>;

/** Every role can read everything. These are the areas that each can also change. */
const CAN_CHANGE = {
  owner: ['ledger', 'google-ads'],
  accountant: ['ledger'],
  marketing: ['google-ads'],
  'read-only': [],
} as const satisfies Record<string, readonly Area[]>;
export type Role = keyof typeof CAN_CHANGE;

const AREA_NAMES = Object.keys(AREAS) as Area[];
export const SCOPES = AREA_NAMES.flatMap((area) => [`${area}:read`, `${area}:write`]);

export interface Person {
  email: string;
  role: Role;
  /** What the role allows, in the areas that the business uses. */
  access: Access;
}

/** Finds a person's role. They have none if they aren't in `ROLES`, or if it has a mistake. */
export function findPerson(
  env: { ROLES?: string; AREAS: string },
  email: string | undefined,
): Person | string {
  if (!env.ROLES) return "Nobody has a role yet, because ROLES isn't set. See docs/setup.md";
  let role: Role | undefined;
  try {
    role = email ? parseRoles(env.ROLES).get(email.toLowerCase()) : undefined;
  } catch (error) {
    return error instanceof Error ? error.message : "ROLES can't be read";
  }
  if (!email || !role) {
    return `${email ?? 'Someone without an email'} has no role here. Ask the owner for one`;
  }
  const used = env.AREAS.split(',').map((area) => area.trim());
  const changes: readonly Area[] = CAN_CHANGE[role];
  return {
    email: email.toLowerCase(),
    role,
    access: forEachArea((area) => {
      if (!used.includes(area)) return 'none';
      return changes.includes(area) ? 'write' : 'read';
    }),
  };
}

/** The part of a person's access that they gave to an app. */
export function limitTo(access: Access, scopes: string[]): Access {
  return forEachArea((area) => {
    if (access[area] === 'none' || !scopes.includes(`${area}:read`)) return 'none';
    return access[area] === 'write' && scopes.includes(`${area}:write`) ? 'write' : 'read';
  });
}

/** The scopes for some access. Being able to change something includes reading it. */
export function toScopes(access: Access): string[] {
  return AREA_NAMES.flatMap((area) => {
    if (access[area] === 'none') return [];
    return access[area] === 'write' ? [`${area}:read`, `${area}:write`] : [`${area}:read`];
  });
}

export function forEachArea(level: (area: Area) => Level): Access {
  return Object.fromEntries(AREA_NAMES.map((area) => [area, level(area)])) as Access;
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
