-- Synthetic 2.30.2 data. See README.md.
BEGIN;
CREATE TABLE coordinators (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, selection TEXT NOT NULL,
        title TEXT NOT NULL, thread_id TEXT, launch_state TEXT NOT NULL DEFAULT 'new');
CREATE TABLE knowledge (
        project_id TEXT PRIMARY KEY, text TEXT NOT NULL, updated_at TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}');
CREATE TABLE knowledge_history (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, text TEXT NOT NULL, details TEXT NOT NULL, recorded_at TEXT NOT NULL);
CREATE TABLE memory_aliases (
      scope TEXT NOT NULL, alias TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(scope,alias),
      FOREIGN KEY(scope,key) REFERENCES memory_facts(scope,key) ON DELETE CASCADE);
CREATE TABLE memory_facts (
      scope TEXT NOT NULL, key TEXT NOT NULL, category TEXT NOT NULL, value TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'current', source TEXT NOT NULL, corrected INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(scope,key));
INSERT INTO memory_facts VALUES('__workspace__','reply-length','preference','The user prefers short replies.','current','{"kind":"user","reference":"upgrade-message-0","recordedAt":"2026-12-26T21:46:59.194Z"}',0,'2026-12-26T21:46:59.194Z','2026-12-26T21:46:59.194Z');
CREATE TABLE memory_journal (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
      source TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE memory_proposals (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, key TEXT NOT NULL, previous_value TEXT NOT NULL,
      value TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(scope,key) REFERENCES memory_facts(scope,key) ON DELETE CASCADE);
CREATE TABLE memory_revisions (
      id INTEGER PRIMARY KEY, scope TEXT NOT NULL, key TEXT NOT NULL, category TEXT NOT NULL,
      value TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, corrected INTEGER NOT NULL,
      recorded_at TEXT NOT NULL);
CREATE TABLE messages (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, work_id TEXT, created_at TEXT NOT NULL);
INSERT INTO messages VALUES('upgrade-message-0','__workspace__','user','Remember the marker ALPHA-42.','upgrade-message-0','2026-12-26T21:46:57.954Z');
INSERT INTO messages VALUES('message:provider:codex:native-item:msg_135b662397f14c41b5b972b4962b495d','__workspace__','assistant','Reply 1 on 00f9780d','upgrade-message-0','2026-12-26T21:46:57.961Z');
INSERT INTO messages VALUES('upgrade-message-1','__workspace__','user','What did I ask first?','upgrade-message-1','2026-12-26T21:46:58.131Z');
INSERT INTO messages VALUES('message:provider:codex:native-item:msg_a5aab8a3aec04fd9aceffb10abbc6142','__workspace__','assistant','Reply 2 on 00f9780d','upgrade-message-1','2026-12-26T21:46:58.138Z');
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings VALUES('personal-memory-v1','{"version":1,"migratedAt":"2026-12-26T21:46:50.628Z"}');
INSERT INTO settings VALUES('chat-t3-runtime','{"environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","workspace":"@ROOT@/source/tot/chat/workspace","baseDir":"@ROOT@/source/tot/chat/backend-data","version":"2.30.2"}');
INSERT INTO settings VALUES('connection','{"environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","endpoint":"http://127.0.0.1:44842","owner":"tot","authenticated":true}');
INSERT INTO settings VALUES('chat-t3-auth','{"accessToken":"synthetic-expired"}');
INSERT INTO settings VALUES('worker-stream-auth','{"accessToken":"synthetic-expired"}');
INSERT INTO settings VALUES('chat-catalog','{"environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","providers":[{"instanceId":"codex","driver":"codex","displayName":"Codex","continuation":{"groupKey":"codex:home:@ROOT@/source/home/.codex"},"showInteractionModeToggle":true,"reportsContextWindow":true,"enabled":true,"installed":true,"version":"0.156.1","status":"ready","auth":{"status":"authenticated","type":"chatgpt","label":"ChatGPT Pro 20x Subscription","email":"t@example.invalid"},"checkedAt":"2026-12-26T21:46:54.430Z","models":[{"slug":"gpt-5.4","name":"GPT-5.4","isCustom":false,"isDefault":true,"capabilities":{"optionDescriptors":[{"id":"reasoningEffort","label":"Reasoning","type":"select","options":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium","isDefault":true},{"id":"high","label":"High"}],"currentValue":"medium"}]}}],"slashCommands":[{"name":"compact","description":"Summarize the conversation and reduce context usage"},{"name":"goal","description":"Set a goal Codex keeps working toward until it is done","input":{"hint":"Objective, or pause, resume, clear"}},{"name":"feedback","description":"Send this thread and Codex logs to OpenAI","input":{"hint":"Describe the issue (optional)"}}],"skills":[],"usageLimits":{"checkedAt":"2026-12-26T21:46:54.430Z","windows":[],"unavailable":{"reason":"probeFailed","message":"Codex could not read usage (JSON-RPC -32601)."}},"versionAdvisory":{"status":"unknown","currentVersion":"0.156.1","latestVersion":null,"updateCommand":"@ROOT@/codex update","canUpdate":true,"canInstallVersion":false,"checkedAt":"2026-12-26T21:46:57.514Z","message":null},"compatibilityAdvisory":{"status":"supported","message":null,"recommendedVersion":null,"recommendedRange":">=0.159.0"}}]}');
INSERT INTO settings VALUES('coordinator-backend','"tot-t3"');
INSERT INTO settings VALUES('chat-selection','{"providerId":"codex","providerTitle":"Codex","modelId":"gpt-5.4","modelTitle":"GPT-5.4","options":{"reasoningEffort":"medium"},"runtimeMode":"approval-required","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551"}');
INSERT INTO settings VALUES('chat-access-ceiling','"approval-required"');
INSERT INTO settings VALUES('chat-current-session','"54482069-57fe-45ca-a6ff-1ec91a580688"');
INSERT INTO settings VALUES('work-source:upgrade-message-0','{"backend":"tot-t3","sessionId":"54482069-57fe-45ca-a6ff-1ec91a580688","epoch":"2612ffc8-6438-4b41-a96a-7f86bb439cfe","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"tot-chat:54482069-57fe-45ca-a6ff-1ec91a580688","runId":"run:thread:tot-chat%3A54482069-57fe-45ca-a6ff-1ec91a580688:ordinal:1","messageId":"upgrade-message-0"}');
INSERT INTO settings VALUES('work-source:upgrade-message-1','{"backend":"tot-t3","sessionId":"54482069-57fe-45ca-a6ff-1ec91a580688","epoch":"2612ffc8-6438-4b41-a96a-7f86bb439cfe","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"tot-chat:54482069-57fe-45ca-a6ff-1ec91a580688","runId":"run:thread:tot-chat%3A54482069-57fe-45ca-a6ff-1ec91a580688:ordinal:2","messageId":"upgrade-message-1"}');
INSERT INTO settings VALUES('chat-session:54482069-57fe-45ca-a6ff-1ec91a580688','{"id":"54482069-57fe-45ca-a6ff-1ec91a580688","backend":"tot-t3","epoch":"2612ffc8-6438-4b41-a96a-7f86bb439cfe","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"tot-chat:54482069-57fe-45ca-a6ff-1ec91a580688","projectId":"tot-chat-project:b2e4823e-1e7b-4cd6-af06-d94fd8138551","state":"idle","activeInputId":null,"activeRunId":null,"createdAt":"2026-12-26T21:46:58.139Z","updatedAt":"2026-12-26T21:46:58.139Z","selection":{"providerId":"codex","providerTitle":"Codex","modelId":"gpt-5.4","modelTitle":"GPT-5.4","options":{"reasoningEffort":"medium"},"runtimeMode":"approval-required","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551"}}');
INSERT INTO settings VALUES('chat-handoff','{"epoch":"2612ffc8-6438-4b41-a96a-7f86bb439cfe","phase":"active","to":{"threadId":"tot-chat:54482069-57fe-45ca-a6ff-1ec91a580688","sessionId":"54482069-57fe-45ca-a6ff-1ec91a580688","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551"}}');
INSERT INTO settings VALUES('acting-for:b2e4823e-1e7b-4cd6-af06-d94fd8138551:af5d747f-020a-4793-9e46-52b2964c2309:run:run:thread:af5d747f-020a-4793-9e46-52b2964c2309:ordinal:1','{"originId":"upgrade-message-0","route":"worker","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"af5d747f-020a-4793-9e46-52b2964c2309","runId":"run:thread:af5d747f-020a-4793-9e46-52b2964c2309:ordinal:1","dispatch":"worker:af5d747f-020a-4793-9e46-52b2964c2309","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","boundAt":"2026-12-26T21:46:59.005Z"}');
INSERT INTO settings VALUES('request-owners:upgrade-message-0','[{"originId":"upgrade-message-0","route":"worker","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"af5d747f-020a-4793-9e46-52b2964c2309","runId":"run:thread:af5d747f-020a-4793-9e46-52b2964c2309:ordinal:1","dispatch":"worker:af5d747f-020a-4793-9e46-52b2964c2309","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","boundAt":"2026-12-26T21:46:59.005Z"},{"originId":"upgrade-message-0","route":"worker","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"af5d747f-020a-4793-9e46-52b2964c2309","runId":"run:thread:af5d747f-020a-4793-9e46-52b2964c2309:ordinal:2","dispatch":"worker:af5d747f-020a-4793-9e46-52b2964c2309","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","boundAt":"2026-12-26T21:46:59.005Z"},{"originId":"upgrade-message-0","route":"worker","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"21deedb9-9e59-42a7-bf85-9e453c17867c","runId":"run:thread:21deedb9-9e59-42a7-bf85-9e453c17867c:ordinal:1","dispatch":"worker:21deedb9-9e59-42a7-bf85-9e453c17867c","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","boundAt":"2026-12-26T21:46:59.005Z"}]');
INSERT INTO settings VALUES('acting-for:b2e4823e-1e7b-4cd6-af06-d94fd8138551:af5d747f-020a-4793-9e46-52b2964c2309:run:run:thread:af5d747f-020a-4793-9e46-52b2964c2309:ordinal:2','{"originId":"upgrade-message-0","route":"worker","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"af5d747f-020a-4793-9e46-52b2964c2309","runId":"run:thread:af5d747f-020a-4793-9e46-52b2964c2309:ordinal:2","dispatch":"worker:af5d747f-020a-4793-9e46-52b2964c2309","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","boundAt":"2026-12-26T21:46:59.005Z"}');
INSERT INTO settings VALUES('acting-for:b2e4823e-1e7b-4cd6-af06-d94fd8138551:21deedb9-9e59-42a7-bf85-9e453c17867c:run:run:thread:21deedb9-9e59-42a7-bf85-9e453c17867c:ordinal:1','{"originId":"upgrade-message-0","route":"worker","environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"21deedb9-9e59-42a7-bf85-9e453c17867c","runId":"run:thread:21deedb9-9e59-42a7-bf85-9e453c17867c:ordinal:1","dispatch":"worker:21deedb9-9e59-42a7-bf85-9e453c17867c","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","boundAt":"2026-12-26T21:46:59.005Z"}');
INSERT INTO settings VALUES('workers:upgrade-message-0','[{"environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"af5d747f-020a-4793-9e46-52b2964c2309","runId":"run:thread:af5d747f-020a-4793-9e46-52b2964c2309:ordinal:2","status":"completed","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","title":"Worker"},{"environmentId":"b2e4823e-1e7b-4cd6-af06-d94fd8138551","threadId":"21deedb9-9e59-42a7-bf85-9e453c17867c","runId":"run:thread:21deedb9-9e59-42a7-bf85-9e453c17867c:ordinal:1","status":"running","projectId":"tot-project:f2ef0e83-9862-487e-9fca-3c4a5bb0941f","title":"Worker"}]');
INSERT INTO settings VALUES('act-as-revision','"b1d53e83-4e3f-44b9-b2ac-634e7ccc8f6c"');
INSERT INTO settings VALUES('act-as-thread-project:tot-persona:8e3de639-55dc-48d7-949f-c1c6daa5640e','"tot-chat-project:b2e4823e-1e7b-4cd6-af06-d94fd8138551"');
INSERT INTO settings VALUES('act-as-thread:coach','"tot-persona:8e3de639-55dc-48d7-949f-c1c6daa5640e"');
INSERT INTO settings VALUES('act-as-threads:coach','["tot-persona:8e3de639-55dc-48d7-949f-c1c6daa5640e"]');
INSERT INTO settings VALUES('act-as-delivered:persona-upgrade-0001','{"threadId":"tot-persona:8e3de639-55dc-48d7-949f-c1c6daa5640e","messageId":"persona:c911523bcc28d9da552ba984b2ba68c0e20babfffbb817d94adbf6b9e35f606c","runId":"run:thread:tot-persona%3A8e3de639-55dc-48d7-949f-c1c6daa5640e:ordinal:1"}');
INSERT INTO settings VALUES('group-rooms','[{"id":"group-bcf5a022-d902-41dc-b92b-b5d205276923","name":"Kitchen","memberIds":["coach","tot"],"goal":"Eat well","createdAt":"2026-12-26T21:46:59.171Z","updatedAt":"2026-12-26T21:46:59.174Z"}]');
INSERT INTO settings VALUES('group-room-messages:group-bcf5a022-d902-41dc-b92b-b5d205276923','[{"id":"group-upgrade-0001","author":{"kind":"user","id":"owner"},"text":"Just a note.","createdAt":"2026-12-26T21:46:59.174Z","hop":0}]');
INSERT INTO settings VALUES('group-room-routes','[{"id":"r","roomId":"group-bcf5a022-d902-41dc-b92b-b5d205276923","sourceId":"group-upgrade-0001","asked":[],"fallback":[],"direct":false}]');
INSERT INTO settings VALUES('acting-for:other:remote-worker:run:remote-run','{"environmentId": "other", "threadId":"remote-worker","runId":"remote-run"}');
INSERT INTO settings VALUES('workers:remote-request','[{"environmentId": "other","threadId":"remote-worker","runId":"remote-run","status":"running"}]');
INSERT INTO settings VALUES('preferences','{"theme":"dark","nickname":"Ink"}');
INSERT INTO settings VALUES('pairing:instanceId','"4b38d034-f916-4235-8866-07b5e0fb80c9"');
INSERT INTO settings VALUES('photo:ee69041f-0ed6-45ff-baae-58c337906c40','{"id":"ee69041f-0ed6-45ff-baae-58c337906c40","type":"image","path":"ee69041f-0ed6-45ff-baae-58c337906c40.png","name":"marker.png","mimeType":"image/png","sizeBytes":70,"imageDimensions":{"width":1,"height":1},"uploadedAt":1798321619194,"providerSessionId":"54482069-57fe-45ca-a6ff-1ec91a580688","claimed":"upgrade-message-0"}');
INSERT INTO settings VALUES('message-photos:upgrade-message-0','["ee69041f-0ed6-45ff-baae-58c337906c40"]');
CREATE TABLE tot_routine_runs (id TEXT PRIMARY KEY, routine_id TEXT NOT NULL, scheduled_for TEXT NOT NULL, value TEXT NOT NULL);
INSERT INTO tot_routine_runs VALUES('routine-run-cut','routine-87455ee5721f9d6d888e2a8f3106be2c5f6fc62b','2026-01-01T00:00:00.000Z','{"id":"routine-run-cut","routineId":"routine-87455ee5721f9d6d888e2a8f3106be2c5f6fc62b","title":"Routine 1","prompt":"Check.","timeZone":"UTC","scheduledFor":"2026-01-01T00:00:00.000Z","status":"running","error":null}');
CREATE TABLE tot_routine_webhook_queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, routine_id TEXT NOT NULL, run_id TEXT NOT NULL UNIQUE, event_key TEXT NOT NULL, value TEXT NOT NULL);
CREATE TABLE tot_routines (id TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO tot_routines VALUES('routine-89a8dc020ee4e8215aa7154b5b9368c33bed5462','{"id":"routine-89a8dc020ee4e8215aa7154b5b9368c33bed5462","sourceWorkId":"upgrade-message-0","title":"Routine 0","prompt":"Check.","timeZone":"Pacific/Auckland","schedule":{"type":"fixed_time","timeOfDay":"06:45","weekdays":[2,4]},"enabled":true,"nextRunAt":"2098-12-28T17:45:00.000Z","lastRunAt":null,"lastRunStatus":"never","lastError":null}');
INSERT INTO tot_routines VALUES('routine-87455ee5721f9d6d888e2a8f3106be2c5f6fc62b','{"id":"routine-87455ee5721f9d6d888e2a8f3106be2c5f6fc62b","sourceWorkId":"upgrade-message-0","title":"Routine 1","prompt":"Check.","timeZone":"America/Sao_Paulo","schedule":{"type":"fixed_time","timeOfDay":"23:10"},"enabled":true,"nextRunAt":"2098-12-27T02:10:00.000Z","lastRunAt":null,"lastRunStatus":"never","lastError":null}');
INSERT INTO tot_routines VALUES('routine-322049e4c32815e1e08ae09fb69b76367041bb65','{"id":"routine-322049e4c32815e1e08ae09fb69b76367041bb65","sourceWorkId":"upgrade-message-0","title":"Routine 2","prompt":"Check.","timeZone":"UTC","schedule":{"type":"interval","everyMs":86400000},"enabled":true,"nextRunAt":"2098-12-27T21:46:59.191Z","lastRunAt":null,"lastRunStatus":"never","lastError":null}');
INSERT INTO tot_routines VALUES('routine-7640d833001f8c50f7e90ef6772f246f4713ab9d','{"id":"routine-7640d833001f8c50f7e90ef6772f246f4713ab9d","sourceWorkId":"upgrade-message-0","title":"Routine 3","prompt":"Check.","timeZone":"Europe/London","schedule":{"type":"event","event":"webhook","maxRunsPerDay":3},"enabled":true,"nextRunAt":null,"lastRunAt":null,"lastRunStatus":"never","lastError":null}');
INSERT INTO tot_routines VALUES('routine-419c571645502cd5a5fc4a3262a620d73bbe771d','{"id":"routine-419c571645502cd5a5fc4a3262a620d73bbe771d","sourceWorkId":"upgrade-message-0","title":"Routine 4","prompt":"Check.","timeZone":"Asia/Tokyo","schedule":{"type":"once","runAt":"2099-01-01T21:34:05.000Z"},"enabled":true,"nextRunAt":"2099-01-01T21:34:05.000Z","lastRunAt":null,"lastRunStatus":"never","lastError":null}');
CREATE TABLE work (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, coordinator_id TEXT NOT NULL,
        request TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL,
        thread_id TEXT, run_id TEXT, message_id TEXT, credential_id TEXT,
        result TEXT, error TEXT, activity TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
INSERT INTO work VALUES('upgrade-message-0','__workspace__','tot-t3:54482069-57fe-45ca-a6ff-1ec91a580688','Remember the marker ALPHA-42.','Remember the marker ALPHA-42.','completed','tot-chat:54482069-57fe-45ca-a6ff-1ec91a580688','run:thread:tot-chat%3A54482069-57fe-45ca-a6ff-1ec91a580688:ordinal:1','upgrade-message-0',NULL,'Reply 1 on 00f9780d',NULL,'[]','2026-12-26T21:46:57.954Z','2026-12-26T21:46:57.961Z');
INSERT INTO work VALUES('upgrade-message-1','__workspace__','tot-t3:54482069-57fe-45ca-a6ff-1ec91a580688','What did I ask first?','What did I ask first?','completed','tot-chat:54482069-57fe-45ca-a6ff-1ec91a580688','run:thread:tot-chat%3A54482069-57fe-45ca-a6ff-1ec91a580688:ordinal:2','upgrade-message-1',NULL,'Reply 2 on 00f9780d',NULL,'[]','2026-12-26T21:46:58.131Z','2026-12-26T21:46:58.139Z');
INSERT INTO work VALUES('routine-run-cut','__workspace__','tot-t3:54482069-57fe-45ca-a6ff-1ec91a580688','Check.','','running','tot-chat:54482069-57fe-45ca-a6ff-1ec91a580688',NULL,NULL,NULL,NULL,NULL,'[]','2026-12-26T21:46:59.192Z','2026-12-26T21:46:59.192Z');
CREATE TABLE worker_wakes (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      phase TEXT GENERATED ALWAYS AS (json_extract(value,'$.phase')) STORED,
      work_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.workId')) STORED,
      run_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.runId')) STORED,
      environment_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.environmentId')) STORED,
      next_attempt_at TEXT GENERATED ALWAYS AS (json_extract(value,'$.nextAttemptAt')) STORED,
      observed_at TEXT GENERATED ALWAYS AS (json_extract(value,'$.observedAt')) STORED);
INSERT INTO worker_wakes VALUES('worker-wake:other:remote-worker:remote-run','{"phase":"pending","workId":"remote-request","environmentId":"other","threadId":"remote-worker","runId":"remote-run"}');
CREATE INDEX memory_commitment_request ON memory_facts(json_extract(source,'$.workId'))
      WHERE category='commitment' AND status='open';
CREATE INDEX memory_current_by_category ON memory_facts(category, corrected DESC, updated_at DESC) WHERE status IN ('current','open');
CREATE INDEX memory_facts_category ON memory_facts(scope,category,updated_at DESC);
CREATE INDEX memory_notes_date ON memory_journal(scope,created_at DESC);
CREATE INDEX memory_proposals_key ON memory_proposals(scope,key);
CREATE INDEX memory_revision_key ON memory_revisions(scope,key,recorded_at DESC);
CREATE INDEX messages_project ON messages(project_id, created_at);
CREATE INDEX messages_timeline ON messages(created_at);
CREATE INDEX messages_work ON messages(work_id);
CREATE INDEX settings_brief_fingerprint ON settings(json_extract(value,'$.fingerprint'))
        WHERE key GLOB 'developer-brief:*';
CREATE INDEX settings_pending_task_wake ON settings(json_extract(value,'$.workId'), key)
        WHERE key GLOB 'task-wake:*' AND json_extract(value,'$.phase') IS NOT 'obsolete'
        AND json_extract(value,'$.phase') IS NOT 'accepted';
CREATE INDEX settings_worker_report_run ON settings(
      json_extract(value,'$.event.environmentId'), json_extract(value,'$.event.threadId'),
      json_extract(value,'$.event.runId')) WHERE key GLOB 'worker-report:*';
CREATE INDEX tot_routine_finished ON tot_routine_runs(json_extract(value,'$.finishedAt')) WHERE json_extract(value,'$.finishedAt') IS NOT NULL;
CREATE INDEX tot_routine_runs_owner ON tot_routine_runs(routine_id, scheduled_for);
CREATE INDEX tot_routine_unfinished ON tot_routine_runs(routine_id, scheduled_for DESC)
        WHERE json_extract(value,'$.status') NOT IN ('succeeded','failed','cancelled','skipped');
CREATE INDEX tot_routine_webhook_queue_owner ON tot_routine_webhook_queue(routine_id, seq);
CREATE INDEX work_project_recent ON work(project_id, created_at DESC);
CREATE INDEX work_run ON work(run_id);
CREATE INDEX work_status ON work(status);
CREATE INDEX worker_wakes_phase ON worker_wakes(phase, next_attempt_at);
CREATE INDEX worker_wakes_run ON worker_wakes(run_id);
CREATE INDEX worker_wakes_work ON worker_wakes(work_id);
COMMIT;
