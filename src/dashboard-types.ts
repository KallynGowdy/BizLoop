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

export interface ConnectedApp {
  id: string;
  name: string;
  /** The site it's from. */
  host: string;
  /** What it can do now. */
  access: Access;
  since: string;
}
