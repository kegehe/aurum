/**
 * 资源清单导出。
 *
 * 只格式化已经查出的元数据，不碰文件字节。列表和导出共用同一套 where / orderBy，
 * 这里只负责把一行资源写成 CSV 或 JSON。
 */

export const CATALOG_EXPORT_BATCH = 500;

const CSV_COLUMNS = [
  '标题',
  '文件名',
  '类型',
  '大小',
  '作者',
  '来源',
  '分类',
  '获取方式',
  '下载状态',
  '创建时间',
] as const;

export type CatalogColumn = (typeof CSV_COLUMNS)[number];

export interface CatalogSourceRow {
  title: string;
  originalFilename: string;
  resourceType: string;
  sizeBytes: bigint | number;
  author: string | null;
  source: string | null;
  acquisitionMode: string;
  createdAt: Date | string;
  category: { name: string } | null;
  locators: Array<{ lastError: string | null }>;
}

const RESOURCE_TYPE_LABELS: Record<string, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  text: '文本',
  document: '文档',
  archive: '压缩包',
  model3d: '3D 模型',
  font: '字体',
  game_asset: '游戏素材',
  other: '其他',
};

const ACQUISITION_LABELS: Record<string, string> = {
  local_upload: '本地上传',
  link_only: '链接',
  metadata_only: '远程元数据',
  archive_snapshot: '归档快照',
  mirror_file: '镜像文件',
};

export type CatalogRecord = Record<CatalogColumn, string>;

function label(map: Record<string, string>, value: string): string {
  return map[value] ?? value;
}

/** 与列表卡片一致：仅链接 / 待下载 / 下载失败 / 已在本地 */
export function catalogDownloadStatus(row: CatalogSourceRow): string {
  if (row.acquisitionMode === 'link_only') return '仅链接';
  if (row.acquisitionMode === 'metadata_only') {
    return row.locators.some((locator) => locator.lastError) ? '下载失败' : '待下载';
  }
  return '已在本地';
}

export function toCatalogRecord(row: CatalogSourceRow): CatalogRecord {
  const createdAt =
    row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt);
  return {
    标题: row.title,
    文件名: row.originalFilename,
    类型: label(RESOURCE_TYPE_LABELS, row.resourceType),
    大小: row.sizeBytes.toString(),
    作者: row.author ?? '',
    来源: row.source ?? '',
    分类: row.category?.name ?? '',
    获取方式: label(ACQUISITION_LABELS, row.acquisitionMode),
    下载状态: catalogDownloadStatus(row),
    创建时间: createdAt,
  };
}

/** RFC 4180；以 = + - @ 开头的单元格加前缀，避免表格软件当成公式 */
function csvCell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvLine(record: CatalogRecord): string {
  return CSV_COLUMNS.map((column) => csvCell(record[column])).join(',');
}

export async function* catalogExportChunks(
  format: 'csv' | 'json',
  fetchBatch: (skip: number, take: number) => Promise<CatalogSourceRow[]>,
): AsyncGenerator<string> {
  if (format === 'csv') {
    yield `\uFEFF${CSV_COLUMNS.join(',')}\n`;
  } else {
    yield '[';
  }

  let skip = 0;
  let jsonStarted = false;
  for (;;) {
    const batch = await fetchBatch(skip, CATALOG_EXPORT_BATCH);
    if (batch.length === 0) break;
    if (format === 'csv') {
      yield `${batch.map((row) => csvLine(toCatalogRecord(row))).join('\n')}\n`;
    } else {
      const body = batch.map((row) => JSON.stringify(toCatalogRecord(row))).join(',');
      yield jsonStarted ? `,${body}` : body;
      jsonStarted = true;
    }
    if (batch.length < CATALOG_EXPORT_BATCH) break;
    skip += batch.length;
  }

  if (format === 'json') yield ']';
}
