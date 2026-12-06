import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  getDesignTask: vi.fn(),
  retryDesignTask: vi.fn(),
}));

vi.mock('@/lib/api/design', () => ({
  getDesignTask: mocks.getDesignTask,
  retryDesignTask: mocks.retryDesignTask,
}));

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

import { PublishTaskNotice } from './publish-task-notice';
import { ApiError } from '@/lib/api-client';
import { readDesignPublishTask, rememberDesignPublishTask } from '@/lib/design-publish-task';

const STORAGE_KEY = 'aurum.design-publish-task';

function task(status: string, errorMessage?: string, errorCode?: string) {
  return {
    id: 'task-1',
    taskType: 'render_validate',
    status,
    errorCode,
    errorMessage,
    retryCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('PublishTaskNotice', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.getDesignTask.mockReset();
    mocks.retryDesignTask.mockReset();
  });

  it('同页发布后无需刷新即可出现', async () => {
    mocks.getDesignTask.mockResolvedValue(task('running'));
    render(<PublishTaskNotice />);
    expect(screen.queryByText(/玻璃卡片/)).not.toBeInTheDocument();

    act(() => rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' }));

    expect(await screen.findByText(/仍在后台渲染/)).toBeInTheDocument();
  });

  it('同一任务被重复写入时保留已拿到的状态', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(task('running'));
    render(<PublishTaskNotice />);
    await screen.findByText(/仍在后台渲染/);

    act(() => rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' }));

    expect(screen.getByText(/仍在后台渲染/)).toBeInTheDocument();
    expect(mocks.getDesignTask).toHaveBeenCalledTimes(1);
  });

  it('回到页面时能看到后台发布失败的原因', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(task('failed', '渲染器连接超时'));

    render(<PublishTaskNotice />);

    expect(await screen.findByText(/后台发布失败/)).toHaveTextContent('渲染器连接超时');
    expect(screen.getByText(/玻璃卡片/)).toBeInTheDocument();
  });

  it('后台仍在渲染时提示可以稍后回来', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(task('running'));

    render(<PublishTaskNotice />);

    expect(await screen.findByText(/仍在后台渲染/)).toBeInTheDocument();
  });

  it('任务成功后自动收起，不再打扰', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(task('succeeded'));

    render(<PublishTaskNotice />);

    await waitFor(() => expect(readDesignPublishTask()).toBeNull());
    expect(screen.queryByText(/玻璃卡片/)).not.toBeInTheDocument();
  });

  it('读不到任务状态时给出可重试的提示', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockRejectedValue(new Error('网络错误'));

    render(<PublishTaskNotice />);

    expect(await screen.findByText(/暂时读不到/)).toHaveTextContent('网络错误');
    expect(screen.getByRole('button', { name: /刷新/ })).toBeInTheDocument();
  });

  it('渲染失败可以在提示条里直接重试', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(task('failed', '渲染器超时', 'DESIGN_TASK_FAILED'));
    mocks.retryDesignTask.mockResolvedValue(task('pending'));

    render(<PublishTaskNotice />);
    await screen.findByText(/后台发布失败/);

    await userEvent.click(screen.getByRole('button', { name: /重试/ }));

    expect(mocks.retryDesignTask).toHaveBeenCalledWith('task-1');
    expect(await screen.findByText(/仍在后台渲染/)).toBeInTheDocument();
  });

  it('门禁失败不提供重试入口', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(
      task('failed', '对比度不足', 'DESIGN_PUBLISH_GATE_FAILED'),
    );

    render(<PublishTaskNotice />);
    await screen.findByText(/后台发布失败/);

    expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument();
  });

  it('发布阶段失败不提供重试入口', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(
      task('failed', '正式版本已变化', 'DESIGN_PUBLISH_FAILED'),
    );

    render(<PublishTaskNotice />);
    await screen.findByText(/后台发布失败/);

    expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument();
  });

  it('瞬时发布失败仍提供重试入口', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(
      task('failed', 'database is locked', 'DESIGN_PUBLISH_TRANSIENT'),
    );

    render(<PublishTaskNotice />);
    await screen.findByText(/后台发布失败/);

    expect(screen.getByRole('button', { name: /重试/ })).toBeInTheDocument();
  });

  it('任务最终成功时通知页面清掉自己的失败提示', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(task('succeeded'));
    const onRecovered = vi.fn();

    render(<PublishTaskNotice onRecovered={onRecovered} />);

    await waitFor(() => expect(onRecovered).toHaveBeenCalledTimes(1));
  });

  it('任务已被清理（404）时自动移除陈旧记录', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockRejectedValue(
      new ApiError({ statusCode: 404, message: '设计任务不存在', error: 'Not Found' }),
    );

    render(<PublishTaskNotice />);

    await waitFor(() => expect(readDesignPublishTask()).toBeNull());
    expect(screen.queryByText(/玻璃卡片/)).not.toBeInTheDocument();
  });

  it('可以手动关闭提示并清掉本地记录', async () => {
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' });
    mocks.getDesignTask.mockResolvedValue(task('failed', '渲染失败'));

    render(<PublishTaskNotice />);
    await screen.findByText(/后台发布失败/);

    await userEvent.click(screen.getByTitle('不再提示'));

    await waitFor(() => expect(readDesignPublishTask()).toBeNull());
    expect(screen.queryByText(/后台发布失败/)).not.toBeInTheDocument();
  });

  it('超过一天的任务记录直接丢弃', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        taskId: 'task-old',
        name: '旧任务',
        at: Date.now() - 25 * 60 * 60 * 1000,
      }),
    );

    render(<PublishTaskNotice />);

    await waitFor(() => expect(readDesignPublishTask()).toBeNull());
    expect(mocks.getDesignTask).not.toHaveBeenCalled();
  });
});
