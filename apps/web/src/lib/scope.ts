import { useQuery } from '@tanstack/react-query';
import { api, type StaffRole } from './api';

/**
 * Who is looking at a costing screen. Staff work inside one business (/v1/businesses/:id);
 * a client always works on their own business (/v1/me), and the API takes the id from the token.
 */
export type Scope =
  | { kind: 'staff'; businessId: string; role: StaffRole; canApproveReports: boolean }
  | { kind: 'client'; canEdit: boolean };

export const basePath = (s: Scope) => (s.kind === 'staff' ? `/v1/businesses/${s.businessId}` : '/v1/me');

/** Where screens link to, per audience. */
export const appPath = (s: Scope, sub: string) =>
  s.kind === 'staff' ? `/staff/businesses/${s.businessId}/${sub}` : `/portal/${sub}`;

export const canEdit = (s: Scope) => s.kind === 'staff' || s.canEdit;

export type StaffMe = {
  kind: 'staff';
  id: string;
  email: string;
  full_name: string;
  role: StaffRole;
  can_approve_reports: boolean;
  can_assign_consultants: boolean;
  can_manage_workspaces: boolean;
  can_manage_operators: boolean;
};
export type ClientMe = {
  kind: 'client';
  canEdit: boolean;
  business: {
    id: string;
    business_name: string;
    client_name: string;
    currency: string;
    workspace_status: string;
    licence_status: string;
    licence_starts_on: string | null;
    licence_expires_on: string | null;
  };
};

export function useMe<T extends StaffMe | ClientMe>() {
  return useQuery({ queryKey: ['me'], queryFn: () => api<T>('/v1/me'), staleTime: 60_000 });
}

/** Staff permission checks mirroring the API guard (the API stays the authority). */
export const can = {
  approveReports: (m: StaffMe) => m.role === 'super_admin' || m.can_approve_reports,
  assign: (m: StaffMe) => m.role === 'super_admin' || (m.role === 'admin' && m.can_assign_consultants),
  manageWorkspace: (m: StaffMe) => m.role === 'super_admin' || (m.role === 'admin' && m.can_manage_workspaces),
  editBusiness: (m: StaffMe) => m.role === 'super_admin' || m.role === 'admin',
  superAdmin: (m: StaffMe) => m.role === 'super_admin',
  /** The Team page: the Super Admin for everyone, an Admin for Operator accounts where permitted. */
  manageTeam: (m: StaffMe) => m.role === 'super_admin' || (m.role === 'admin' && m.can_manage_operators),
};
