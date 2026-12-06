'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { exportResourceCatalog, type CatalogExportFormat } from '@/lib/api/resources';
import type { SearchResourcesParams } from '@/lib/types';

/**
 * 按调用方给出的筛选参数导出清单。资源库传当前筛选，回收站传 deletedOnly。
 */
export function ExportCatalogButton({
  params,
  total,
  disabled,
}: {
  params: SearchResourcesParams;
  total?: number;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (format: CatalogExportFormat) => {
    setBusy(true);
    try {
      const { count } = await exportResourceCatalog(params, format);
      if (count !== null && total !== undefined && count !== total) {
        toast.warning(
          `已导出 ${count} 条，当前列表显示 ${total} 条。列表可能刚变化，刷新后再对一下。`,
        );
      } else {
        toast.success(count === null ? '清单已开始下载' : `已导出 ${count} 条清单`);
      }
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出清单失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-1"
        onClick={() => setOpen(true)}
        disabled={disabled || busy}
      >
        <Download className="h-4 w-4" />
        导出清单
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>导出清单</DialogTitle>
            <DialogDescription>
              按当前筛选和排序导出资源元数据，不包含文件内容。大小是字节数。
              {total !== undefined ? ` 当前列表共 ${total} 项。` : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => void run('json')} disabled={busy}>
              JSON
            </Button>
            <Button onClick={() => void run('csv')} disabled={busy}>
              {busy ? '导出中…' : 'CSV'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
