-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_design_candidate_proposals" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "draftId" TEXT NOT NULL,
    "baseVersionId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "rationale" TEXT,
    "patch" TEXT NOT NULL,
    "structuredDiff" TEXT,
    "impactReport" TEXT,
    "status" TEXT NOT NULL DEFAULT 'planned',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "design_candidate_proposals_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "design_drafts" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "design_candidate_proposals_baseVersionId_fkey" FOREIGN KEY ("baseVersionId") REFERENCES "design_versions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_design_candidate_proposals" ("baseVersionId", "createdAt", "draftId", "id", "impactReport", "label", "patch", "rationale", "status", "structuredDiff", "updatedAt") SELECT "baseVersionId", "createdAt", "draftId", "id", "impactReport", "label", "patch", "rationale", "status", "structuredDiff", "updatedAt" FROM "design_candidate_proposals";
DROP TABLE "design_candidate_proposals";
ALTER TABLE "new_design_candidate_proposals" RENAME TO "design_candidate_proposals";
CREATE INDEX "design_candidate_proposals_draftId_status_idx" ON "design_candidate_proposals"("draftId", "status");
CREATE INDEX "design_candidate_proposals_baseVersionId_idx" ON "design_candidate_proposals"("baseVersionId");
CREATE TABLE "new_design_drafts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT,
    "documentId" TEXT NOT NULL,
    "baseVersionId" TEXT NOT NULL,
    "draftRevision" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'editing',
    "lockVersion" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "design_drafts_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "design_change_sessions" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "design_drafts_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "design_documents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "design_drafts_baseVersionId_fkey" FOREIGN KEY ("baseVersionId") REFERENCES "design_versions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_design_drafts" ("baseVersionId", "createdAt", "documentId", "draftRevision", "expiresAt", "id", "lockVersion", "sessionId", "status", "updatedAt") SELECT "baseVersionId", "createdAt", "documentId", "draftRevision", "expiresAt", "id", "lockVersion", "sessionId", "status", "updatedAt" FROM "design_drafts";
DROP TABLE "design_drafts";
ALTER TABLE "new_design_drafts" RENAME TO "design_drafts";
CREATE INDEX "design_drafts_documentId_status_idx" ON "design_drafts"("documentId", "status");
CREATE INDEX "design_drafts_baseVersionId_idx" ON "design_drafts"("baseVersionId");
CREATE INDEX "design_drafts_sessionId_idx" ON "design_drafts"("sessionId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

