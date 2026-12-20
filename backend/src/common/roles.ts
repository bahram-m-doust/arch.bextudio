/**
 * admin        platform admin: every brand, general skills, users
 * brand_admin  one brand: its knowledge, users and projects
 * designer     one brand: runs phases
 * client       one brand: reads and approves gates
 */
export const ROLES = ['admin', 'brand_admin', 'designer', 'client'] as const;
export type Role = (typeof ROLES)[number];

export interface AuthUser {
  id: string;
  role: Role;
  brandId: string | null;
  email: string;
}
