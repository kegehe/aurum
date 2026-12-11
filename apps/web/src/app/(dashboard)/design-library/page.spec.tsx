import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import type { ComposePreviewResult } from '@/lib/api/design';
import { composeDesignAuto, composeDesignPreview, getDesignTask } from '@/lib/api/design';
import DesignCreatePage from './page';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  searchParams: new URLSearchParams(''),
}));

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
  useRouter: () => mocks.router,
  useSearchParams: () => mocks.searchParams,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/api/style', () => ({ analyzeStyle: vi.fn() }));

vi.mock('@/lib/api/design', () => ({
  composeDesignAuto: vi.fn(),
  composeDesignPreview: vi.fn(),
  composeDesignPublish: vi.fn(),
  getDesignTask: vi.fn(),
  retryDesignTask: vi.fn(),
}));

const PREVIEW: ComposePreviewResult = {
  content: { schemaVersion: 'aurum.component.v2' },
  css: '.x{color:red}',
  html: '<div class="x">预览</div>',
  tokensUsed: [],
  skippedTokens: [],
  controls: [],
  applied: [],
  skipped: [],
  gate: { passed: true, errors: [], contrasts: [], undeterminable: [] },
};

const SUCCEEDED_TASK = {
  id: 'task-1',
  taskType: 'ai_compose',
  status: 'succeeded',
  retryCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  result: JSON.stringify({
    candidates: [
      {
        kind: 'component',
        name: '磨砂按钮',
        label: '方案 A',
        rationale: '理由',
        content: { schemaVersion: 'aurum.component.v2' },
      },
    ],
    failures: [],
  }),
};

async function generateOnce() {
  render(<DesignCreatePage />);
  await userEvent.type(screen.getByPlaceholderText(/磨砂玻璃按钮/), '磨砂玻璃按钮');
  await userEvent.click(screen.getByRole('button', { name: '生成' }));
}

/**
 * 全新安装第一次用「一句话生成」。
 *
 * 库里一套配色都没有时服务端会当场装上内置默认配色并接着生成。资产库里因此多出
 * 一套用户没点过的配色——页面必须说一声，而不是让它悄悄出现。
 */
describe('一句话生成首次使用', () => {
  beforeEach(() => {
    vi.mocked(getDesignTask).mockResolvedValue(SUCCEEDED_TASK);
    vi.mocked(composeDesignPreview).mockResolvedValue(PREVIEW);
  });

  it('服务端自动装上内置配色时如实告知，并照常给出方案', async () => {
    vi.mocked(composeDesignAuto).mockResolvedValue({
      taskId: 'task-1',
      themeDocumentId: 'theme-1',
      bootstrappedTheme: { documentId: 'theme-1', name: '靛蓝商务' },
    });

    await generateOnce();

    expect(await screen.findByRole('button', { name: '磨砂按钮' })).toBeInTheDocument();
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('靛蓝商务'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('库里已有配色时不提"自动装上"这回事', async () => {
    vi.mocked(composeDesignAuto).mockResolvedValue({
      taskId: 'task-1',
      themeDocumentId: 'theme-1',
      bootstrappedTheme: null,
    });

    await generateOnce();

    await waitFor(() => expect(composeDesignPreview).toHaveBeenCalled());
    expect(toast.info).not.toHaveBeenCalled();
  });
});
