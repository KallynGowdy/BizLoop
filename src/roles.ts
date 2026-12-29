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
export const ROLES = {
  owner: ['ledger', 'google-ads'],
  accountant: ['ledger'],
  marketing: ['google-ads'],
  'read-only': [],
} as const satisfies Record<string, readonly Area[]>;
export type Role = keyof typeof ROLES;

const AREA_NAMES = Object.keys(AREAS) as Area[];
export const SCOPES = AREA_NAMES.flatMap((area) => [`${area}:read`, `${area}:write`]);

export interface Person {
  email: string;
  role: Role;
  /** What the role allows, in the areas that the business uses. */
  access: Access;
}

export function isRole(role: unknown): role is Role {
  return typeof role === 'string' && Object.hasOwn(ROLES, role);
}

/** An email the way it's saved, or null if it isn't one. */
export function parseEmail(written: unknown): string | null {
  if (typeof written !== 'string') return null;
  const email = written.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@,;<>"]+@[^\s@,;<>"]+$/.test(email) ? email : null;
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
