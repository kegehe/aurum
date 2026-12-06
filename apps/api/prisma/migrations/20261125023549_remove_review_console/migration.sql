/*
  Warnings:

  - You are about to drop the `design_candidate_versions` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `design_change_set_drafts` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `design_change_set_items` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `design_change_sets` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the column `candidateSlotsReleasedAt` on the `design_tasks` table. All the data in the column will be lost.
  - You are about to drop the column `restoredFromVersionId` on the `design_versions` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "design_candidate_versions_candidateId_versionId_key";

-- DropIndex
DROP INDEX "design_change_set_drafts_draftId_key";

-- DropIndex
DROP INDEX "design_change_set_drafts_changeSetId_draftId_key";

-- DropIndex
DROP INDEX "design_change_set_drafts_draftId_idx";

-- DropIndex
DROP INDEX "design_change_set_items_changeSetId_documentId_key";

-- DropIndex
DROP INDEX "design_change_set_items_documentId_status_idx";

-- DropIndex
DROP INDEX "design_change_sets_status_createdAt_idx";

-- DropIndex
DROP INDEX "design_change_sets_draftId_key";

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "design_candidate_versions";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "design_change_set_drafts";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "design_change_set_items";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "design_change_sets";
PRAGMA foreign_keys=on;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_design_tasks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT,
    "candidateId" TEXT,
    "taskType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "input" TEXT,
    "result" TEXT,
    "idempotencyKey" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" DATETIME,
    "leaseToken" TEXT,
    "leaseExpiresAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "design_tasks_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "design_change_sessions" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "design_tasks_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "design_candidate_proposals" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_design_tasks" ("candidateId", "createdAt", "errorCode", "errorMessage", "finishedAt", "id", "idempotencyKey", "input", "leaseExpiresAt", "leaseToken", "result", "retryCount", "sessionId", "startedAt", "status", "taskType", "updatedAt") SELECT "candidateId", "createdAt", "errorCode", "errorMessage", "finishedAt", "id", "idempotencyKey", "input", "leaseExpiresAt", "leaseToken", "result", "retryCount", "sessionId", "startedAt", "status", "taskType", "updatedAt" FROM "design_tasks";
DROP TABLE "design_tasks";
ALTER TABLE "new_design_tasks" RENAME TO "design_tasks";
CREATE INDEX "design_tasks_status_createdAt_idx" ON "design_tasks"("status", "createdAt");
CREATE INDEX "design_tasks_status_leaseExpiresAt_idx" ON "design_tasks"("status", "leaseExpiresAt");
CREATE UNIQUE INDEX "design_tasks_candidateId_taskType_idempotencyKey_key" ON "design_tasks"("candidateId", "taskType", "idempotencyKey");
CREATE TABLE "new_design_versions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "documentId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'token',
    "baseVersionId" TEXT,
    "content" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "summary" TEXT,
    "changeKind" TEXT NOT NULL DEFAULT 'create',
    "publishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "design_versions_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "design_documents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "design_versions_baseVersionId_fkey" FOREIGN KEY ("baseVersionId") REFERENCES "design_versions" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_design_versions" ("baseVersionId", "changeKind", "content", "contentHash", "createdAt", "documentId", "format", "id", "publishedAt", "summary", "versionNumber") SELECT "baseVersionId", "changeKind", "content", "contentHash", "createdAt", "documentId", "format", "id", "publishedAt", "summary", "versionNumber" FROM "design_versions";
DROP TABLE "design_versions";
ALTER TABLE "new_design_versions" RENAME TO "design_versions";
CREATE INDEX "design_versions_documentId_publishedAt_idx" ON "design_versions"("documentId", "publishedAt");
CREATE INDEX "design_versions_baseVersionId_idx" ON "design_versions"("baseVersionId");
CREATE UNIQUE INDEX "design_versions_documentId_versionNumber_key" ON "design_versions"("documentId", "versionNumber");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
