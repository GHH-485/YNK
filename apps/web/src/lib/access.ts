export const isCompanyAdmin = (role?: string) => role === 'owner' || role === 'admin';
export const managesTasks = (role?: string) => isCompanyAdmin(role) || role === 'manager';
export const canSeeTeam = (role?: string, roleKey?: string) => managesTasks(role) || roleKey === 'ceo';
export const canExport = (role?: string, roleKey?: string) => canSeeTeam(role, roleKey) || roleKey === 'accountant';
export const isStaff = (role?: string) => managesTasks(role) || role === 'member';
const roleNames: Record<string, string> = { owner: 'Owner', admin: 'Company Admin', manager: 'Manager', member: 'Staff', guest: 'Guest' };
export const roleLabel = (role = '') => roleNames[role] ?? role;

const staffPages = new Set(['/docs', '/chat', '/dashboard', '/whiteboard', '/goals', '/time', '/ai']);
const managementTabs = new Set(['members', 'spaces', 'fields', 'automations', 'ai', 'integrations', 'security', 'trash']);
export const featureLabels = {
  tasks: 'Tasks', docs: 'Docs & Wiki', chat: 'Chat', dashboard: 'Dashboards', whiteboard: 'Whiteboards',
  goals: 'Goals & OKRs', time: 'Time tracking', ai: 'YNK Brain',
};
export type FeatureFlags = Partial<Record<keyof typeof featureLabels, boolean>>;
const taskPages = new Set(['/everything', '/space', '/folder', '/list']);

export function companyPageAllowed(path: string, role?: string, platformAdmin?: boolean, features?: FeatureFlags, roleKey?: string) {
  const page = '/' + path.split('/')[1];
  if (page === '/admin') return platformAdmin === true;
  const feature = taskPages.has(page) ? 'tasks' : page.slice(1) as keyof FeatureFlags;
  if (features?.[feature] === false) return false;
  if (page === '/dashboard' || page === '/teams') return features?.dashboard !== false && canSeeTeam(role, roleKey);
  return !staffPages.has(page) || isStaff(role);
}

export const settingsTabAllowed = (tab: string, role?: string) => !managementTabs.has(tab) || isCompanyAdmin(role);
