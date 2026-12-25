import { fireEvent, render, screen, within } from '@testing-library/react';

import MobileBottomNav from '@/components/MobileBottomNav';
import TopSearchBar from '@/components/TopSearchBar';

const push = jest.fn();
let mockPathname = '/';
let mockParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => mockParams,
  useRouter: () => ({ push }),
}));
jest.mock('@/components/ThemeToggle', () => ({
  ThemeToggle: () => <button>切换外观</button>,
}));
jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} />
  ),
}));

describe('Light Cinema navigation', () => {
  beforeEach(() => {
    mockPathname = '/';
    mockParams = new URLSearchParams();
    push.mockReset();
  });

  it('keeps four mobile destinations and exposes personal content through one menu', () => {
    const open = jest.fn();
    render(<MobileBottomNav activePath='/?tab=favorites' onOpenMenu={open} />);
    const nav = screen.getByRole('navigation', { name: '手机导航' });
    expect(within(nav).getAllByRole('link')).toHaveLength(3);
    expect(within(nav).getByRole('link', { name: '发现' })).toHaveAttribute(
      'href',
      '/douban'
    );
    expect(within(nav).getByRole('link', { name: '首页' })).toHaveAttribute(
      'data-active',
      'false'
    );
    const mine = within(nav).getByRole('button', { name: '我的' });
    expect(mine).toHaveAttribute('data-active', 'true');
    fireEvent.click(mine);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('keeps TV mode switch out of the shared header and submits search queries', () => {
    mockPathname = '/search';
    mockParams = new URLSearchParams('q=庆余年&mode=ai&tv=0');
    render(<TopSearchBar />);
    expect(
      screen.queryByRole('link', { name: '进入电视模式' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'AI 找片' })).toHaveAttribute(
      'href',
      '/search?mode=ai&q=%E5%BA%86%E4%BD%99%E5%B9%B4'
    );

    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: ' 三体 ' },
    });
    fireEvent.submit(screen.getByRole('search'));
    expect(push).toHaveBeenCalledWith('/search?q=%E4%B8%89%E4%BD%93');
  });
});
