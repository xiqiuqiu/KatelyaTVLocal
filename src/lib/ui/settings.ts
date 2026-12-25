export const TV_MODE_SUPPORTED_ROUTES = [
  '/',
  '/search',
  '/history',
  '/play',
  '/douban',
  '/discover',
  '/settings',
  '/admin',
] as const;

export function isTvModeSupportedRoute(pathname: string): boolean {
  return TV_MODE_SUPPORTED_ROUTES.some(
    (route) =>
      pathname === route || (route !== '/' && pathname.startsWith(`${route}/`))
  );
}

export const adminSections = [
  { id: 'siteConfig', label: '站点配置' },
  { id: 'videoSource', label: '视频源' },
  { id: 'userConfig', label: '用户' },
  { id: 'inviteConfig', label: '邀请码' },
  { id: 'aiUsage', label: 'AI 用量' },
  { id: 'playbackDebug', label: '播放质量' },
] as const;

export type AdminSectionId = (typeof adminSections)[number]['id'];

const LEGACY_GROUP_TO_SECTION: Record<string, AdminSectionId> = {
  content: 'siteConfig',
  access: 'userConfig',
  diagnostics: 'playbackDebug',
};

const PERSONAL_LEGACY_KEYS = new Set(['device', 'library', 'account']);

export function resolveAdminSection(
  value: string | null | undefined
): AdminSectionId | null {
  if (!value) return null;
  const direct = adminSections.find((item) => item.id === value);
  if (direct) return direct.id;
  return LEGACY_GROUP_TO_SECTION[value] ?? null;
}

export function isLegacyPersonalSettingsKey(
  value: string | null | undefined
): boolean {
  return Boolean(value && PERSONAL_LEGACY_KEYS.has(value));
}
