-- Ask thread scope (spec combined-explorer, review finding ask-4; app/shared/threads.ts).
-- A thread is private to the account that started it (owner), or shared with every account.
-- The server writes owner and scope explicitly when it creates a thread (app/server/store.ts createThread).
-- The defaults keep older rows and the rows that main writes shared and visible: main's inserts leave both columns out.
-- Additions only: main reads ai.threads with SELECT * and its schema drops the new keys.
ALTER TABLE ai.threads ADD COLUMN IF NOT EXISTS owner String DEFAULT '';
ALTER TABLE ai.threads ADD COLUMN IF NOT EXISTS scope LowCardinality(String) DEFAULT 'shared';
