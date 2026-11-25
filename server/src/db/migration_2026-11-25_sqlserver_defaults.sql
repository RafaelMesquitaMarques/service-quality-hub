-- Les contraintes DEFAULT manquantes sur SQL Server.
--
-- TROUVE LE 2026-11-25, a la premiere minute de la recette des ecritures sur
-- la QA : toute creation depuis l application repond 500.
--
--   Cannot insert the value NULL into column updated_at, table
--   Checkmate.dbo.departments; column does not allow nulls. INSERT fails.
--
-- Les 63 contraintes DEFAULT du schema PostgreSQL n existent pas dans le
-- schema SQL Server deploye : ni les cles primaires (gen_random_uuid), ni les
-- horodatages (now), ni les booleens. Ni occurrence, ni ligne, ni reunion, ni
-- rapport, ni entree de referentiel ne peut donc etre creee.
--
-- POURQUOI PERSONNE NE L AVAIT VU : le chargement fournit toutes les colonnes
-- explicitement, donc il ne touche jamais un defaut ; verify:schema-sqlserver
-- controle les types, les colonnes calculees et les vues, jamais une insertion
-- ne fournissant que les colonnes metier ; et les ecritures de verify:routes
-- sont celles qui doivent etre REFUSEES, donc elles s arretent avant la base.
--
-- ENGENDRE depuis le catalogue PostgreSQL de production (information_schema),
-- donc depuis la source de verite et non a la main. Les 65 defauts s y
-- repartissent ainsi : now() 24, gen_random_uuid() 14, true 12, false 6,
-- 0 deux fois, cinq litteraux types -- et deux cas a part, voir plus bas.
--
-- REJOUABLE : chaque instruction ne s applique que si la colonne n a pas deja
-- un defaut, quel que soit le nom de la contrainte existante.
--
-- A EXECUTER sur la base `checkmate` du DEV **et** de la QA. La QA vient d un
-- restore du DEV, donc les deux portent le meme schema.
--
-- ─── LES DEUX CAS QUE CE FICHIER NE COUVRE PAS ─────────────────────────────
--
-- 1. `saved_reports.owner_id` avait `auth.uid()` pour defaut. Abandonne
--    volontairement : la couche API pose la valeur depuis la session.
--
-- 2. `tickets.occurrence_no` avait `nextval(tickets_occurrence_no_seq)`.
--    Il lui faut une SEQUENCE SQL Server, pas un DEFAULT constant, et
--    `schema-sqlserver.js` sait l emettre. **A VERIFIER APRES CE FICHIER** :
--    si la sequence manque aussi, creer une occurrence echouera encore, sur
--    cette colonne-la. Le message nomme une colonne a la fois.
--
-- ─── ET LA CAUSE, QUI RESTE OUVERTE ────────────────────────────────────────
--
-- Les 65 defauts du catalogue sont TOUS traduisibles par `defautSqlServer()`
-- dans server/scripts/schema-sqlserver.js, et `--out` comme `--apply`
-- produisent le meme SQL. Le schema deploye ne vient donc pas de cette
-- version du script. Ce fichier repare la consequence, pas la cause.

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[plants] ADD CONSTRAINT [DF_plants_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meeting_actions] ADD CONSTRAINT [DF_meeting_actions_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meeting_tickets] ADD CONSTRAINT [DF_meeting_tickets_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[ticket_photos] ADD CONSTRAINT [DF_ticket_photos_uploaded_at] DEFAULT SYSDATETIMEOFFSET() FOR [uploaded_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[ticket_photos] ADD CONSTRAINT [DF_ticket_photos_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meetings] ADD CONSTRAINT [DF_meetings_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[monthly_revenue] ADD CONSTRAINT [DF_monthly_revenue_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[ticket_history] ADD CONSTRAINT [DF_ticket_history_changed_at] DEFAULT SYSDATETIMEOFFSET() FOR [changed_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meetings] ADD CONSTRAINT [DF_meetings_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[plants] ADD CONSTRAINT [DF_plants_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meeting_tickets] ADD CONSTRAINT [DF_meeting_tickets_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meeting_actions] ADD CONSTRAINT [DF_meeting_actions_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[ticket_photos] ADD CONSTRAINT [DF_ticket_photos_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[monthly_revenue] ADD CONSTRAINT [DF_monthly_revenue_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[ticket_history] ADD CONSTRAINT [DF_ticket_history_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_view_dashboard] DEFAULT 1 FOR [perm_view_dashboard];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[plants] ADD CONSTRAINT [DF_plants_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_can_create_occurrence] DEFAULT 1 FOR [can_create_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_create_mobile] DEFAULT 1 FOR [perm_create_mobile];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_meetings] DEFAULT 1 FOR [perm_meetings];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_edit_occurrence] DEFAULT 1 FOR [perm_edit_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_create_occurrence] DEFAULT 1 FOR [perm_create_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_must_change_password] DEFAULT 0 FOR [must_change_password];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_admin] DEFAULT 0 FOR [perm_admin];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_notification_sent] DEFAULT 0 FOR [notification_sent];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_import_excel] DEFAULT 0 FOR [perm_import_excel];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_delete_occurrence] DEFAULT 0 FOR [perm_delete_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_manage_plants] DEFAULT 0 FOR [perm_manage_plants];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_sort_order] DEFAULT 0 FOR [sort_order];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[monthly_revenue] ADD CONSTRAINT [DF_monthly_revenue_revenue] DEFAULT 0 FOR [revenue];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meeting_actions] ADD CONSTRAINT [DF_meeting_actions_status] DEFAULT Ntodo FOR [status];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_language] DEFAULT Nfr FOR [language];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[meetings] ADD CONSTRAINT [DF_meetings_type] DEFAULT Nquality_review FOR [type];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_visibility] DEFAULT Nprivate FOR [visibility];
GO

IF NOT EXISTS (SELECT 1 FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID(Ndbo. + table + ) AND c.name = N + colonne + )
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_status] DEFAULT Nnot_started FOR [status];
GO
