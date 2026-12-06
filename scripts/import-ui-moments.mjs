#!/usr/bin/env node
/**
 * 把 apps/web/src/moments 里的 36 条微交互切成独立的资产包，并写进设计资产库。
 *
 * 用法：
 *   node scripts/import-ui-moments.mjs --dry-run          # 只生成资产包到 artifacts/moments-assets
 *   node scripts/import-ui-moments.mjs --api http://localhost:3000/api
 *   node scripts/import-ui-moments.mjs --only bars-fade,snap-grid
 *   node scripts/import-ui-moments.mjs --api http://localhost:3000/api --force   # 已存在则追加版本
 *
 * 切分依据是源文件里的 `#region moment:<id>` 标记，所以组件与样式仍然只有一份作者源：
 * 改了 components.tsx / moments.css，重跑本脚本即可得到新的资产版本。
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.join(root, 'apps', 'web', 'src', 'moments');
const outDir = path.join(root, 'artifacts', 'moments-assets');

const args = process.argv.slice(2);
const readFlag = (name, fallback) => {
  const index = args.indexOf(name);
  const next = args[index + 1];
  // 不能把下一个开关当成值：`--api --force` 会让 apiBase 变成 "--force"
  return index >= 0 && next && !next.startsWith('--') ? next : fallback;
};
const dryRun = args.includes('--dry-run') || !args.includes('--api');
const force = args.includes('--force');
const apiMissingValue = args.includes('--api') && !readFlag('--api', '');
const apiBase = readFlag('--api', 'http://localhost:3000/api').replace(/\/$/, '');
const only = readFlag('--only', '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const REGION = /\/\* #region (moment:)?([a-z0-9-]+) \*\/([\s\S]*?)\/\* #endregion \*\//g;

function sliceRegions(text) {
  const regions = new Map();
  for (const match of text.matchAll(REGION)) {
    regions.set(match[2], match[3].trim());
  }
  return regions;
}

function componentName(regionCode) {
  const match = /export function ([A-Za-z0-9_]+)/.exec(regionCode);
  if (!match) throw new Error('region 里找不到 export function');
  return match[1];
}

/** 取「一句话」用作 whenToUse，避免把 technique 硬切成半个词。 */
function firstClause(text, max = 42) {
  const clause = text.split(/[；;。]/)[0].trim();
  return clause.length > max ? `${clause.slice(0, max)}…` : clause;
}

async function main() {
  if (apiMissingValue) {
    throw new Error('--api 后面要跟地址，例如：--api http://localhost:3001/api');
  }
  const meta = JSON.parse(await readFile(path.join(sourceDir, 'meta.json'), 'utf8'));
  const componentRegions = sliceRegions(
    await readFile(path.join(sourceDir, 'components.tsx'), 'utf8'),
  );
  const cssRegions = sliceRegions(await readFile(path.join(sourceDir, 'moments.css'), 'utf8'));

  // 反向校验：源文件里存在、但 meta.json 没收录的 region 会被静默丢弃，这里直接报错
  const metaIds = new Set(meta.moments.map((moment) => moment.id));
  for (const [file, regions] of [
    ['components.tsx', componentRegions],
    ['moments.css', cssRegions],
  ]) {
    const orphans = [...regions.keys()].filter((key) => key !== 'base' && !metaIds.has(key));
    if (orphans.length > 0) {
      throw new Error(`${file} 里有 meta.json 未收录的 region: ${orphans.join(', ')}`);
    }
  }

  const baseCss = cssRegions.get('base');
  if (!baseCss) throw new Error('moments.css 缺少 base region');

  // 预览外壳的 body 是 `display:grid; place-items:center` 且带浅色底（packages/design-preview
  // 的 shell 追加在资产 CSS 之后，改不动），所以画布用 fixed 铺满视口，绕开 grid 的收缩居中。
  // 组件的尺寸是 px 写死的（一个 ~150px 的胶囊），而快照画布是 1440×960，不放大时缩略图里
  // 只剩一个小点，因此在宽视口放大 2.8 倍；详情面板的 iframe 很窄，保持 1:1 避免溢出。
  const previewCss = `
.mo-preview {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px;
  box-sizing: border-box;
  background: #0b0b0b;
}
@media (min-width: 1000px) {
  .mo-preview > .mo {
    transform: scale(2.8);
  }
}
`.trim();

  const targets = meta.moments.filter((moment) => only.length === 0 || only.includes(moment.id));
  const packages = [];

  for (const moment of targets) {
    const regionCode = componentRegions.get(moment.id);
    const styleCode = cssRegions.get(moment.id);
    if (!regionCode) throw new Error(`components.tsx 缺少 region: ${moment.id}`);
    if (!styleCode) throw new Error(`moments.css 缺少 region: ${moment.id}`);

    const name = componentName(regionCode);
    const slug = `moment-${moment.id}`;
    const tsx = `'use client';

import * as React from 'react';

${regionCode}

export default ${name};
`;
    const css = `${baseCss}\n\n${styleCode}\n\n${previewCss}\n`;
    const preview = `import ${name} from '../files/${moment.id}';

export default function Preview() {
  return (
    <div className="mo-preview">
      <${name} />
    </div>
  );
}
`;

    const files = [
      {
        path: `files/${moment.id}.tsx`,
        target: `components/moments/${moment.id}.tsx`,
        type: 'registry:ui',
        language: 'tsx',
        content: tsx,
      },
      {
        path: `files/${moment.id}.css`,
        target: `components/moments/${moment.id}.css`,
        type: 'registry:file',
        language: 'css',
        content: css,
      },
      { path: 'preview/preview.tsx', type: 'asset:preview', language: 'tsx', content: preview },
    ];

    const manifest = {
      schemaVersion: 'aurum.asset.v1',
      slug,
      name: `微交互 · ${moment.zh}`,
      kind: 'component',
      subtype: 'micro-interaction',
      description: `${moment.name}（${moment.zh}）：${moment.technique}`,
      whenToUse: `需要「${firstClause(moment.technique)}」这类反馈时；触发方式为 ${moment.trigger}，时长 ${moment.duration}。`,
      tags: ['微交互', '动效', moment.name, ...moment.tags],
      source: 'import',
      preview: { entry: 'preview/preview.tsx' },
      files: files.map(({ path: filePath, target, type, language }) => ({
        path: filePath,
        target,
        type,
        language,
      })),
      states: ['default', 'active'],
      parts: [{ id: 'root', name: moment.zh, selector: '.mo' }],
      tokens: [],
      motion: {
        trigger: moment.trigger,
        duration: moment.duration,
        easing: moment.easing,
        reducedMotion: 'prefers-reduced-motion 下动画时长压到 1ms（见 moments.css 的 base region）',
      },
      ai: {
        summary: moment.technique,
        usage: `用于${moment.zh}这类微反馈；${moment.duration} / ${moment.easing}`,
        examples: [`<${name} />`],
        antiPatterns: ['不要在同一屏里同时播放超过三条节奏不同的微交互'],
      },
    };

    packages.push({ moment, manifest, files });
  }

  if (dryRun) {
    await rm(outDir, { recursive: true, force: true });
    for (const item of packages) {
      const dir = path.join(outDir, item.moment.id);
      for (const file of item.files) {
        const target = path.join(dir, file.path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, file.content, 'utf8');
      }
      await writeFile(
        path.join(dir, 'manifest.json'),
        `${JSON.stringify(item.manifest, null, 2)}\n`,
        'utf8',
      );
    }
    console.log(`已生成 ${packages.length} 个资产包 → ${path.relative(root, outDir)}`);
    console.log('（未写入资产库；加 --api http://localhost:3000/api 才会 POST）');
    return;
  }

  let created = 0;
  let refreshed = 0;
  let skipped = 0;
  const failures = [];
  for (const item of packages) {
    const response = await fetch(`${apiBase}/design/assets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ manifest: item.manifest, files: item.files, publish: true }),
    });
    if (response.ok) {
      created += 1;
      console.log(`✓ ${item.moment.no} ${item.moment.name}`);
      continue;
    }
    const text = await response.text();
    if (response.status === 409) {
      if (!force) {
        skipped += 1;
        console.log(`· ${item.moment.no} ${item.moment.name} 已存在，跳过`);
        continue;
      }
      const updated = await fetch(`${apiBase}/design/assets/${item.manifest.slug}/versions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ files: item.files, summary: '同步微交互资产源', publish: true }),
      });
      if (updated.ok) {
        refreshed += 1;
        console.log(`↻ ${item.moment.no} ${item.moment.name} 已更新`);
        continue;
      }
      failures.push({
        id: item.moment.id,
        status: updated.status,
        text: (await updated.text()).slice(0, 300),
      });
      console.log(`✗ ${item.moment.no} ${item.moment.name} 更新失败 ${updated.status}`);
      continue;
    }
    failures.push({ id: item.moment.id, status: response.status, text: text.slice(0, 300) });
    console.log(`✗ ${item.moment.no} ${item.moment.name} ${response.status}`);
  }

  console.log(`\n新建 ${created} 条，更新 ${refreshed} 条，已存在跳过 ${skipped} 条，失败 ${failures.length} 条`);
  if (failures.length > 0) {
    for (const failure of failures)
      console.log(`- ${failure.id} (${failure.status}): ${failure.text}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  // 命令行报错只打一句话，堆栈会把真正的原因冲掉
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
