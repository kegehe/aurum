import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NAV_ITEMS } from '@/lib/constants';
import { MobileSidebar } from './mobile-sidebar';

// next/link 依赖 App Router 上下文，单测里替换成普通 <a>
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

type NavItem = (typeof NAV_ITEMS)[number]['items'][number];

// 显式标注回调返回类型：as const 的分组元组类型不一致，直接 flatMap 会被推断成第一组的元素类型
const ALL_ITEMS = NAV_ITEMS.flatMap((group): NavItem[] => [...group.items]);

describe('移动端侧边栏导航', () => {
  it('每个导航项都渲染图标，与桌面端共用图标映射', () => {
    render(<MobileSidebar open onClose={() => {}} />);

    for (const item of ALL_ITEMS) {
      const link = screen.getByRole('link', { name: item.label });
      expect(link.querySelector('svg'), `${item.label} 缺少图标`).not.toBeNull();
    }
  });

  it('来源管理显示地球图标', () => {
    render(<MobileSidebar open onClose={() => {}} />);

    const link = screen.getByRole('link', { name: '来源管理' });
    expect(link.querySelector('svg.lucide-globe')).not.toBeNull();
  });
});
