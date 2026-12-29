/** What `/app/api` answers with. The dashboard uses these too, so nothing here needs a Worker. */
import type { Access, Role } from './roles.ts';

export interface Me {
  business: string;
  email: string;
  role: Role;
  access: Access;
  /** The date where the business is. */
  today: string;
  /** What an app such as Claude connects to. */
  mcp_url: string;
}

export interface PersonWithRole {
  email: string;
  role: Role;
  changed_at: string;
  changed_by: string;
}

/** A time that someone got, changed or lost their role. */
export interface RoleChange {
  id: number;
  at: string;
  who: string;
  email: string;
  /** Null if they were added. */
  before: string | null;
  /** Null if they were removed. */
  role: string | null;
}

export interface RoleHistory {
  /** The newest is first. */
  changes: RoleChange[];
  /** Whether there are older ones. */
  more: boolean;
}

export interface ConnectedApp {
  id: string;
  name: string;
  /** The site it's from. */
  host: string;
  /** What it can do now. */
  access: Access;
  since: string;
}
