-- THE SIS KNOWLEDGE FEED AND THE DOCUMENT CHECKLIST (Agent steps 1 and 2, 17.12.2026; lib/sis.js, src/knowledge.js).
--
-- The same as src/db.js SCHEMA and ADDED_COLUMNS, in the Postgres shape the app gives it on boot (schema crm, COLLATE "C",
-- Row Level Security on with NO policies). The app creates the table and adds the columns itself when it boots, so this
-- file is the record of the change, not a second step. Additive only.

create table if not exists crm.sis_knowledge (
  id         text collate "C" primary key,
  source     text collate "C",
  topic      text collate "C",
  title_en   text collate "C",
  title_lv   text collate "C",
  text_en    text collate "C",
  text_lv    text collate "C",
  version    text collate "C" not null,
  synced_at  text collate "C" not null
);
alter table crm.sis_knowledge enable row level security;

-- the checklist per application: JSON [{kind, label, state}], state missing | received | accepted | requested_again;
-- the medical certificate only ever missing | received (health information stays in the SIS)
alter table crm.sis_applicants add column if not exists documents text collate "C";
alter table crm.sis_applicants add column if not exists documents_changed_at text collate "C";
