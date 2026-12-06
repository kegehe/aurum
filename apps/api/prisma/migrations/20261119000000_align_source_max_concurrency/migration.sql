-- 让 maxConcurrency 的持久化值与真实同步行为一致：
--   1. 列默认值 1 -> 4（与运行时默认并发一致，未配置时保存 4）
--   2. 存量 < 2 的历史默认值回填为 4（此前它们在同步时被当作「未配置」按 4 执行）
-- 之后显式配置的 1 会真的只跑 1 路。
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_sources" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "baseUrl" TEXT,
    "sourceType" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "allowedModes" TEXT NOT NULL DEFAULT 'link_only,metadata_only',
    "termsUrl" TEXT,
    "robotsUrl" TEXT,
    "rateLimitPerMinute" INTEGER NOT NULL DEFAULT 30,
    "downloadIntervalMs" INTEGER NOT NULL DEFAULT 1000,
    "maxConcurrency" INTEGER NOT NULL DEFAULT 4,
    "requiresReview" BOOLEAN NOT NULL DEFAULT false,
    "config" TEXT,
    "autoSyncIntervalHours" INTEGER,
    "downloadDirectory" TEXT,
    "downloadCategoryId" TEXT,
    "lastSyncedAt" DATETIME,
    "lastSyncStatus" TEXT,
    "lastSyncError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "sources_downloadCategoryId_fkey" FOREIGN KEY ("downloadCategoryId") REFERENCES "categories" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_sources" ("allowedModes", "autoSyncIntervalHours", "baseUrl", "config", "createdAt", "downloadDirectory", "downloadIntervalMs", "enabled", "id", "lastSyncError", "lastSyncStatus", "lastSyncedAt", "maxConcurrency", "name", "rateLimitPerMinute", "requiresReview", "robotsUrl", "slug", "sourceType", "termsUrl", "updatedAt") SELECT "allowedModes", "autoSyncIntervalHours", "baseUrl", "config", "createdAt", "downloadDirectory", "downloadIntervalMs", "enabled", "id", "lastSyncError", "lastSyncStatus", "lastSyncedAt", "maxConcurrency", "name", "rateLimitPerMinute", "requiresReview", "robotsUrl", "slug", "sourceType", "termsUrl", "updatedAt" FROM "sources";
DROP TABLE "sources";
ALTER TABLE "new_sources" RENAME TO "sources";
CREATE UNIQUE INDEX "sources_slug_key" ON "sources"("slug");
CREATE INDEX "sources_enabled_idx" ON "sources"("enabled");
CREATE INDEX "sources_downloadCategoryId_idx" ON "sources"("downloadCategoryId");
UPDATE "sources" SET "maxConcurrency" = 4 WHERE "maxConcurrency" < 2;
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
