BEGIN IMMEDIATE;

CREATE TABLE "rss_feed_identities" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "url" TEXT NOT NULL
);
CREATE UNIQUE INDEX "rss_feed_identities_url_key" ON "rss_feed_identities" ("url");

-- Recover the feed URL from the original capture, never from the source's current URL.
CREATE TEMP TABLE "rss_item_identities" AS
SELECT l."id" AS "locatorId", l."resourceId", l."externalId" AS "oldId",
       json_extract(p."rawMetadata", '$.feedUrl') AS "feedUrl"
FROM "resource_locators" l
LEFT JOIN "resource_provenance" p ON p."id" = (
  SELECT candidate."id" FROM "resource_provenance" candidate
  WHERE candidate."resourceId" = l."resourceId" AND candidate."connectorType" = 'rss'
    AND CASE WHEN json_valid(candidate."rawMetadata") THEN
      json_type(candidate."rawMetadata", '$.feedUrl') = 'text'
      AND json_extract(candidate."rawMetadata", '$.feedUrl') <> ''
    ELSE false END
  ORDER BY candidate."capturedAt", candidate."id" LIMIT 1
)
WHERE l."locatorType" = 'download' AND l."identityUrl" = 'rss://image/' || l."externalId";

INSERT INTO "rss_feed_identities" ("id", "url")
SELECT lower(hex(randomblob(16))), "feedUrl"
FROM (SELECT DISTINCT "feedUrl" FROM "rss_item_identities" WHERE "feedUrl" IS NOT NULL);

CREATE TEMP TABLE "rss_item_keys" AS
SELECT items.*, coalesce(feeds."id", 'legacy') || ':' || items."oldId" AS "newId"
FROM "rss_item_identities" AS items
LEFT JOIN "rss_feed_identities" AS feeds ON feeds."url" = items."feedUrl";
CREATE UNIQUE INDEX "rss_item_keys_locator" ON "rss_item_keys" ("locatorId");
CREATE INDEX "rss_item_keys_legacy" ON "rss_item_keys" ("resourceId", "oldId");

-- Vacate the old unique keys before restoring rows with their new identities.
CREATE TEMP TABLE "rss_ledger_backup" AS
SELECT * FROM "source_item_ledger" WHERE "connectorType" = 'rss';
DELETE FROM "source_item_ledger" WHERE "connectorType" = 'rss';

INSERT INTO "source_item_ledger" (
  "id", "connectorType", "externalId", "sourceId", "resourceId", "state", "sha256",
  "sizeBytes", "createdAt", "updatedAt"
)
SELECT ledger."id", ledger."connectorType", coalesce(keys."newId", 'legacy:' || ledger."externalId"),
       ledger."sourceId", ledger."resourceId", ledger."state", ledger."sha256",
       ledger."sizeBytes", ledger."createdAt", ledger."updatedAt"
FROM "rss_ledger_backup" AS ledger
LEFT JOIN "rss_item_keys" AS keys
  ON keys."resourceId" = ledger."resourceId" AND keys."oldId" = ledger."externalId";

UPDATE "resource_locators" SET "externalId" = NULL, "identityUrl" = NULL
WHERE "id" IN (SELECT "locatorId" FROM "rss_item_keys");

UPDATE "resource_locators" AS locator
SET "externalId" = keys."newId", "identityUrl" = 'rss://image/' || keys."newId"
FROM "rss_item_keys" AS keys
WHERE locator."id" = keys."locatorId";

DROP TABLE "rss_ledger_backup";
DROP TABLE "rss_item_keys";
DROP TABLE "rss_item_identities";

COMMIT;
