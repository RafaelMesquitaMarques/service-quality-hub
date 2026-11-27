-- Les valeurs par defaut manquantes sur SQL Server -- VERSION 2 (2026-11-27).
--
-- APPLIQUEE le 2026-11-27 par le TI sur la base checkmate du DEV et de la QA.
-- Verification renvoyee : 65 attendus, 65 presents, 0 manquant sur les deux.
-- Sequence tickets_occurrence_no_seq : QA 2848 (le prochain numero suit le
-- plus grand, 2847) ; DEV 2900 -- elle y existait deja et avait ete avancee,
-- une sequence ne recule pas meme quand l insertion echoue. Ecart sans
-- consequence : aucun numero deja attribue ne peut ressortir.
--
-- A EXECUTER sur la base `checkmate` du DEV, puis sur celle de la QA, en
-- entier (SSMS : F5 ; sqlcmd : -i). Rejouable : chaque instruction ne
-- s applique que si la colonne n a pas encore de valeur par defaut, quel que
-- soit le nom de la contrainte existante. Le lancer deux fois ne change rien.
--
-- RIEN n est supprime, et aucune donnee n est modifiee : une contrainte
-- DEFAULT ne s applique qu aux insertions futures. Seule exception, voir la
-- section 2 : la sequence des numeros de reclamation est creee si elle
-- manque.
--
-- A la fin, trois tableaux de verification : c est eux qu il faut renvoyer.
--
-- ---------------------------------------------------------------------------
-- POURQUOI UNE VERSION 2
--
-- La version du 2026-11-25 etait inexecutable : dans chaque garde, le nom de
-- la table et de la colonne n avait pas ete substitue -- le texte contenait
-- litteralement   OBJECT_ID(Ndbo. + table + )   -- et les apostrophes des
-- valeurs texte avaient disparu (DEFAULT Ntodo au lieu de DEFAULT 'todo').
-- Elle n a donc rien pu appliquer, ni sur le DEV ni sur la QA.
--
-- Celle-ci est engendree depuis le dump de la base PostgreSQL de production
-- (2026-11-18), chaque defaut traduit par defautSqlServer() de
-- server/scripts/schema-sqlserver.js -- la fonction meme du convertisseur --
-- et elle a ete executee sur un SQL Server 2022 local (meme collation) dont
-- toutes les valeurs par defaut avaient ete retirees, deux fois de suite.
--
-- Par rapport a la version 1 :
--   * ticket_photos.media_type ('image', NOT NULL) y manquait ;
--   * la sequence de tickets.occurrence_no est incluse (section 2). La
--     colonne accepte NULL : sans sequence, creer une reclamation ne donnait
--     AUCUNE erreur, juste une reclamation sans numero ;
--   * un garde-fou arrete tout si la base courante n est pas la bonne.
--
-- Non couvert, volontairement : saved_reports.owner_id (auth.uid() sous
-- PostgreSQL) -- la couche API pose la valeur depuis la session.

-- --- 0. Garde-fou : la base courante doit etre celle de l application -------

IF OBJECT_ID(N'dbo.tickets', N'U') IS NULL
BEGIN
  RAISERROR(N'La base courante ne contient pas dbo.tickets : choisir la base checkmate, puis relancer. Rien n a ete execute.', 16, 1);
  SET NOEXEC ON;
END
GO

-- --- 1. Les 64 valeurs par defaut ------------------------------------------

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.brands') AND name = N'active' AND default_object_id <> 0)
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.brands') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.brands') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.brands') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[brands] ADD CONSTRAINT [DF_brands_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.categories') AND name = N'active' AND default_object_id <> 0)
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.categories') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.categories') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.categories') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[categories] ADD CONSTRAINT [DF_categories_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.clients') AND name = N'active' AND default_object_id <> 0)
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.clients') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.clients') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.clients') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[clients] ADD CONSTRAINT [DF_clients_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.departments') AND name = N'active' AND default_object_id <> 0)
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.departments') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.departments') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.departments') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[departments] ADD CONSTRAINT [DF_departments_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meeting_actions') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meeting_actions] ADD CONSTRAINT [DF_meeting_actions_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meeting_actions') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meeting_actions] ADD CONSTRAINT [DF_meeting_actions_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meeting_actions') AND name = N'status' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meeting_actions] ADD CONSTRAINT [DF_meeting_actions_status] DEFAULT 'todo' FOR [status];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meeting_tickets') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meeting_tickets] ADD CONSTRAINT [DF_meeting_tickets_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meeting_tickets') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meeting_tickets] ADD CONSTRAINT [DF_meeting_tickets_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meetings') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meetings] ADD CONSTRAINT [DF_meetings_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meetings') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meetings] ADD CONSTRAINT [DF_meetings_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.meetings') AND name = N'type' AND default_object_id <> 0)
  ALTER TABLE [dbo].[meetings] ADD CONSTRAINT [DF_meetings_type] DEFAULT 'quality_review' FOR [type];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.monthly_revenue') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[monthly_revenue] ADD CONSTRAINT [DF_monthly_revenue_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.monthly_revenue') AND name = N'revenue' AND default_object_id <> 0)
  ALTER TABLE [dbo].[monthly_revenue] ADD CONSTRAINT [DF_monthly_revenue_revenue] DEFAULT 0 FOR [revenue];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.monthly_revenue') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[monthly_revenue] ADD CONSTRAINT [DF_monthly_revenue_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.occurrence_lines') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.occurrence_lines') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.occurrence_lines') AND name = N'sort_order' AND default_object_id <> 0)
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_sort_order] DEFAULT 0 FOR [sort_order];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.occurrence_lines') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[occurrence_lines] ADD CONSTRAINT [DF_occurrence_lines_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.plants') AND name = N'active' AND default_object_id <> 0)
  ALTER TABLE [dbo].[plants] ADD CONSTRAINT [DF_plants_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.plants') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[plants] ADD CONSTRAINT [DF_plants_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.plants') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[plants] ADD CONSTRAINT [DF_plants_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.saved_reports') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.saved_reports') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.saved_reports') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.saved_reports') AND name = N'visibility' AND default_object_id <> 0)
  ALTER TABLE [dbo].[saved_reports] ADD CONSTRAINT [DF_saved_reports_visibility] DEFAULT 'private' FOR [visibility];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ticket_history') AND name = N'changed_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[ticket_history] ADD CONSTRAINT [DF_ticket_history_changed_at] DEFAULT SYSDATETIMEOFFSET() FOR [changed_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ticket_history') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[ticket_history] ADD CONSTRAINT [DF_ticket_history_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ticket_photos') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[ticket_photos] ADD CONSTRAINT [DF_ticket_photos_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ticket_photos') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[ticket_photos] ADD CONSTRAINT [DF_ticket_photos_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ticket_photos') AND name = N'media_type' AND default_object_id <> 0)
  ALTER TABLE [dbo].[ticket_photos] ADD CONSTRAINT [DF_ticket_photos_media_type] DEFAULT 'image' FOR [media_type];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ticket_photos') AND name = N'uploaded_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[ticket_photos] ADD CONSTRAINT [DF_ticket_photos_uploaded_at] DEFAULT SYSDATETIMEOFFSET() FOR [uploaded_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.tickets') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.tickets') AND name = N'id' AND default_object_id <> 0)
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_id] DEFAULT NEWID() FOR [id];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.tickets') AND name = N'notification_sent' AND default_object_id <> 0)
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_notification_sent] DEFAULT 0 FOR [notification_sent];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.tickets') AND name = N'status' AND default_object_id <> 0)
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_status] DEFAULT 'not_started' FOR [status];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.tickets') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'active' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_active] DEFAULT 1 FOR [active];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'can_create_occurrence' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_can_create_occurrence] DEFAULT 1 FOR [can_create_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'created_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_created_at] DEFAULT SYSDATETIMEOFFSET() FOR [created_at];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'language' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_language] DEFAULT 'fr' FOR [language];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'must_change_password' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_must_change_password] DEFAULT 0 FOR [must_change_password];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_admin' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_admin] DEFAULT 0 FOR [perm_admin];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_create_mobile' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_create_mobile] DEFAULT 1 FOR [perm_create_mobile];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_create_occurrence' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_create_occurrence] DEFAULT 1 FOR [perm_create_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_delete_occurrence' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_delete_occurrence] DEFAULT 0 FOR [perm_delete_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_edit_occurrence' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_edit_occurrence] DEFAULT 1 FOR [perm_edit_occurrence];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_import_excel' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_import_excel] DEFAULT 0 FOR [perm_import_excel];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_manage_plants' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_manage_plants] DEFAULT 0 FOR [perm_manage_plants];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_meetings' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_meetings] DEFAULT 1 FOR [perm_meetings];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'perm_view_dashboard' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_perm_view_dashboard] DEFAULT 1 FOR [perm_view_dashboard];
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.user_profiles') AND name = N'updated_at' AND default_object_id <> 0)
  ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [DF_user_profiles_updated_at] DEFAULT SYSDATETIMEOFFSET() FOR [updated_at];
GO

-- --- 2. Numero de reclamation : tickets.occurrence_no ----------------------
--
-- Une SEQUENCE et non une valeur fixe. Si elle manque, elle est creee pour
-- continuer apres le plus grand numero deja present dans la table. Si elle
-- existe mais est en retard sur ce numero (elle redonnerait des numeros deja
-- attribues), elle est avancee. Elle n est jamais reculee.

IF OBJECT_ID(N'dbo.tickets_occurrence_no_seq', N'SO') IS NULL
BEGIN
  DECLARE @depart int = (SELECT ISNULL(MAX(occurrence_no), 0) + 1 FROM dbo.tickets);
  DECLARE @sql nvarchar(400) = N'CREATE SEQUENCE [dbo].[tickets_occurrence_no_seq] AS int START WITH '
    + CAST(@depart AS nvarchar(20)) + N' INCREMENT BY 1;';
  EXEC sp_executesql @sql;
END
ELSE
BEGIN
  DECLARE @max int = (SELECT ISNULL(MAX(occurrence_no), 0) FROM dbo.tickets);
  DECLARE @courant bigint = (SELECT CAST(current_value AS bigint) FROM sys.sequences
                             WHERE object_id = OBJECT_ID(N'dbo.tickets_occurrence_no_seq'));
  IF @courant <= @max
  BEGIN
    DECLARE @sql2 nvarchar(400) = N'ALTER SEQUENCE [dbo].[tickets_occurrence_no_seq] RESTART WITH '
      + CAST(@max + 1 AS nvarchar(20)) + N';';
    EXEC sp_executesql @sql2;
  END
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.tickets') AND name = N'occurrence_no' AND default_object_id <> 0)
  ALTER TABLE [dbo].[tickets] ADD CONSTRAINT [DF_tickets_occurrence_no] DEFAULT (NEXT VALUE FOR [dbo].[tickets_occurrence_no_seq]) FOR [occurrence_no];
GO

-- --- 3. Verification : le resultat a renvoyer ------------------------------
--
-- Premier tableau : une seule ligne, manquants doit valoir 0.
-- Deuxieme tableau : les colonnes encore SANS valeur par defaut (doit etre vide).
-- Troisieme tableau : la sequence doit etre en avance sur le plus grand numero.

WITH attendus (table_name, column_name) AS (SELECT * FROM (VALUES
  (N'brands', N'active'),
  (N'brands', N'created_at'),
  (N'brands', N'id'),
  (N'brands', N'updated_at'),
  (N'categories', N'active'),
  (N'categories', N'created_at'),
  (N'categories', N'id'),
  (N'categories', N'updated_at'),
  (N'clients', N'active'),
  (N'clients', N'created_at'),
  (N'clients', N'id'),
  (N'clients', N'updated_at'),
  (N'departments', N'active'),
  (N'departments', N'created_at'),
  (N'departments', N'id'),
  (N'departments', N'updated_at'),
  (N'meeting_actions', N'created_at'),
  (N'meeting_actions', N'id'),
  (N'meeting_actions', N'status'),
  (N'meeting_tickets', N'created_at'),
  (N'meeting_tickets', N'id'),
  (N'meetings', N'created_at'),
  (N'meetings', N'id'),
  (N'meetings', N'type'),
  (N'monthly_revenue', N'id'),
  (N'monthly_revenue', N'revenue'),
  (N'monthly_revenue', N'updated_at'),
  (N'occurrence_lines', N'created_at'),
  (N'occurrence_lines', N'id'),
  (N'occurrence_lines', N'sort_order'),
  (N'occurrence_lines', N'updated_at'),
  (N'plants', N'active'),
  (N'plants', N'created_at'),
  (N'plants', N'id'),
  (N'saved_reports', N'created_at'),
  (N'saved_reports', N'id'),
  (N'saved_reports', N'updated_at'),
  (N'saved_reports', N'visibility'),
  (N'ticket_history', N'changed_at'),
  (N'ticket_history', N'id'),
  (N'ticket_photos', N'created_at'),
  (N'ticket_photos', N'id'),
  (N'ticket_photos', N'media_type'),
  (N'ticket_photos', N'uploaded_at'),
  (N'tickets', N'created_at'),
  (N'tickets', N'id'),
  (N'tickets', N'notification_sent'),
  (N'tickets', N'status'),
  (N'tickets', N'updated_at'),
  (N'user_profiles', N'active'),
  (N'user_profiles', N'can_create_occurrence'),
  (N'user_profiles', N'created_at'),
  (N'user_profiles', N'language'),
  (N'user_profiles', N'must_change_password'),
  (N'user_profiles', N'perm_admin'),
  (N'user_profiles', N'perm_create_mobile'),
  (N'user_profiles', N'perm_create_occurrence'),
  (N'user_profiles', N'perm_delete_occurrence'),
  (N'user_profiles', N'perm_edit_occurrence'),
  (N'user_profiles', N'perm_import_excel'),
  (N'user_profiles', N'perm_manage_plants'),
  (N'user_profiles', N'perm_meetings'),
  (N'user_profiles', N'perm_view_dashboard'),
  (N'user_profiles', N'updated_at'),
  (N'tickets', N'occurrence_no')
) v (table_name, column_name))
SELECT COUNT(*) AS attendus,
       SUM(CASE WHEN c.default_object_id <> 0 THEN 1 ELSE 0 END) AS presents,
       SUM(CASE WHEN c.default_object_id <> 0 THEN 0 ELSE 1 END) AS manquants
FROM attendus a
LEFT JOIN sys.columns c ON c.object_id = OBJECT_ID(N'dbo.' + a.table_name) AND c.name = a.column_name;

WITH attendus (table_name, column_name) AS (SELECT * FROM (VALUES
  (N'brands', N'active'),
  (N'brands', N'created_at'),
  (N'brands', N'id'),
  (N'brands', N'updated_at'),
  (N'categories', N'active'),
  (N'categories', N'created_at'),
  (N'categories', N'id'),
  (N'categories', N'updated_at'),
  (N'clients', N'active'),
  (N'clients', N'created_at'),
  (N'clients', N'id'),
  (N'clients', N'updated_at'),
  (N'departments', N'active'),
  (N'departments', N'created_at'),
  (N'departments', N'id'),
  (N'departments', N'updated_at'),
  (N'meeting_actions', N'created_at'),
  (N'meeting_actions', N'id'),
  (N'meeting_actions', N'status'),
  (N'meeting_tickets', N'created_at'),
  (N'meeting_tickets', N'id'),
  (N'meetings', N'created_at'),
  (N'meetings', N'id'),
  (N'meetings', N'type'),
  (N'monthly_revenue', N'id'),
  (N'monthly_revenue', N'revenue'),
  (N'monthly_revenue', N'updated_at'),
  (N'occurrence_lines', N'created_at'),
  (N'occurrence_lines', N'id'),
  (N'occurrence_lines', N'sort_order'),
  (N'occurrence_lines', N'updated_at'),
  (N'plants', N'active'),
  (N'plants', N'created_at'),
  (N'plants', N'id'),
  (N'saved_reports', N'created_at'),
  (N'saved_reports', N'id'),
  (N'saved_reports', N'updated_at'),
  (N'saved_reports', N'visibility'),
  (N'ticket_history', N'changed_at'),
  (N'ticket_history', N'id'),
  (N'ticket_photos', N'created_at'),
  (N'ticket_photos', N'id'),
  (N'ticket_photos', N'media_type'),
  (N'ticket_photos', N'uploaded_at'),
  (N'tickets', N'created_at'),
  (N'tickets', N'id'),
  (N'tickets', N'notification_sent'),
  (N'tickets', N'status'),
  (N'tickets', N'updated_at'),
  (N'user_profiles', N'active'),
  (N'user_profiles', N'can_create_occurrence'),
  (N'user_profiles', N'created_at'),
  (N'user_profiles', N'language'),
  (N'user_profiles', N'must_change_password'),
  (N'user_profiles', N'perm_admin'),
  (N'user_profiles', N'perm_create_mobile'),
  (N'user_profiles', N'perm_create_occurrence'),
  (N'user_profiles', N'perm_delete_occurrence'),
  (N'user_profiles', N'perm_edit_occurrence'),
  (N'user_profiles', N'perm_import_excel'),
  (N'user_profiles', N'perm_manage_plants'),
  (N'user_profiles', N'perm_meetings'),
  (N'user_profiles', N'perm_view_dashboard'),
  (N'user_profiles', N'updated_at'),
  (N'tickets', N'occurrence_no')
) v (table_name, column_name))
SELECT a.table_name, a.column_name,
       CASE WHEN c.column_id IS NULL THEN N'colonne absente' ELSE N'pas de valeur par defaut' END AS probleme
FROM attendus a
LEFT JOIN sys.columns c ON c.object_id = OBJECT_ID(N'dbo.' + a.table_name) AND c.name = a.column_name
WHERE c.default_object_id IS NULL OR c.default_object_id = 0;

SELECT s.name AS sequence_name, s.current_value AS sequence_valeur,
       (SELECT MAX(occurrence_no) FROM dbo.tickets) AS plus_grand_numero
FROM sys.sequences s
WHERE s.object_id = OBJECT_ID(N'dbo.tickets_occurrence_no_seq');
GO

SET NOEXEC OFF;
GO
