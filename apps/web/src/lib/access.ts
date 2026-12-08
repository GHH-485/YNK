export const isCompanyAdmin = (role?: string) => role === 'owner' || role === 'admin';
export const isStaff = (role?: string) => isCompanyAdmin(role) || role === 'member';

const staffPages = new Set(['/docs', '/chat', '/dashboard', '/whiteboard', '/goals', '/time', '/ai']);
const managementTabs = new Set(['members', 'spaces', 'fields', 'automations', 'ai', 'integrations', 'security', 'trash']);

export function companyPageAllowed(path: string, role?: string, platformAdmin?: boolean) {
  const page = '/' + path.split('/')[1];
  if (page === '/admin') return platformAdmin === true;
  return !staffPages.has(page) || isStaff(role);
}

export const settingsTabAllowed = (tab: string, role?: string) => !managementTabs.has(tab) || isCompanyAdmin(role);
