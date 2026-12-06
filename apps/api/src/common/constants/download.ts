/**
 * 来源同步下载并发。
 *
 * 来源的 maxConcurrency 是持久化配置：创建时的默认值、DB 默认值和运行时回退值
 * 必须一致，否则「保存的配置」会与「真实并发」脱节（历史上显式设置 1 却按 4 执行）。
 */

/** 来源未配置 maxConcurrency 时的默认同步下载并发 */
export const DEFAULT_SOURCE_MAX_CONCURRENCY = 4;

/** 同步下载并发上限（防止 maxConcurrency 误配打爆远程服务） */
export const SOURCE_MAX_CONCURRENCY_CAP = 20;
