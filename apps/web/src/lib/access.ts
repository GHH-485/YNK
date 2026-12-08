export const isCompanyAdmin = (role?: string) => role === 'owner' || role === 'admin';
export const managesTasks = (role?: string) => isCompanyAdmin(role) || role === 'manager';
export const isStaff = (role?: string) => managesTasks(role) || role === 'member';
const roleNames: Record<string, string> = { owner: 'Owner', admin: 'Company Admin', manager: 'Manager', member: 'Staff', guest: 'Guest' };
export const roleLabel = (role = '') => roleNames[role] ?? role;

const staffPages = new Set(['/docs', '/chat', '/dashboard', '/whiteboard', '/goals', '/time', '/ai']);
const managementTabs = new Set(['members', 'spaces', 'fields', 'automations', 'ai', 'integrations', 'security', 'trash']);

export function companyPageAllowed(path: string, role?: string, platformAdmin?: boolean) {
  const page = '/' + path.split('/')[1];
  if (page === '/admin') return platformAdmin === true;
  if (page === '/dashboard') return managesTasks(role);
  return !staffPages.has(page) || isStaff(role);
}

export const settingsTabAllowed = (tab: string, role?: string) => !managementTabs.has(tab) || isCompanyAdmin(role);
