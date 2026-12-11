import type { ComponentType } from 'react';
import {
  BarChart3,
  Download,
  FolderOpen,
  Globe,
  LayoutDashboard,
  Library,
  Link as LinkIcon,
  Palette,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import type { NAV_ITEMS } from './constants';

/** NAV_ITEMS 中声明的全部图标名，新增导航项时自动收窄 */
export type NavIconName = (typeof NAV_ITEMS)[number]['items'][number]['icon'];

/**
 * 侧边栏导航图标映射，桌面端与移动端共用。
 * Record<NavIconName, ...> 会在 NAV_ITEMS 新增图标而未补充映射时报类型错误。
 */
export const NAV_ICON_MAP: Record<NavIconName, ComponentType<{ className?: string }>> = {
  LayoutDashboard,
  FolderOpen,
  Upload,
  Link: LinkIcon,
  Download,
  Trash2,
  Globe,
  Wand2,
  Library,
  BarChart3,
  Settings,
  Sparkles,
  Palette,
  ShieldCheck,
};
