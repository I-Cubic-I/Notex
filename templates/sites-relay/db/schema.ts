import { sqliteTable, text, integer, uniqueIndex, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
export const receivers = sqliteTable("receivers", {
  id:text("id").primaryKey(),name:text("name").notNull(),tokenHash:text("token_hash"),pairingHash:text("pairing_hash"),pairingExpires:integer("pairing_expires"),
  createdAt:integer("created_at").notNull(),lastSeen:integer("last_seen"),revoked:integer("revoked").notNull().default(0),
  socketConnected:integer("socket_connected").notNull().default(0),pendingCount:integer("pending_count").notNull().default(0),failedCount:integer("failed_count").notNull().default(0),
}, t=>[uniqueIndex("receiver_token").on(t.tokenHash),uniqueIndex("receiver_pairing").on(t.pairingHash)]);
export const devices = sqliteTable("devices", {
  id: text("id").primaryKey(), name: text("name").notNull(), tokenHash: text("token_hash"), pairingHash: text("pairing_hash"),
  pairingExpires: integer("pairing_expires"), createdAt: integer("created_at").notNull(), lastSeen: integer("last_seen"), revoked: integer("revoked").notNull().default(0),
  localReconnect: integer("local_reconnect").notNull().default(0),
}, t => [uniqueIndex("device_token").on(t.tokenHash), uniqueIndex("device_pairing").on(t.pairingHash)]);
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(), deviceId: text("device_id").notNull().references(() => devices.id),
  conversationId: text("conversation_id").notNull(), title: text("title").notNull(), channelId: text("channel_id").notNull(), rootTs: text("root_ts"),
  mode: text("mode").notNull().default("watch"), createdAt: integer("created_at").notNull(),
  registrationKey:text("registration_key").notNull().default(""),onceTurnId:text("once_turn_id"),
  modeRevision:integer("mode_revision").notNull().default(0),
  connectionRevision:integer("connection_revision").notNull().default(0),
}, t => [uniqueIndex("device_conversation").on(t.deviceId, t.conversationId), uniqueIndex("slack_thread").on(t.channelId, t.rootTs)]);
export const deviceDiagnostics=sqliteTable("device_diagnostics",{
 deviceId:text("device_id").primaryKey().references(()=>devices.id),sequence:integer("sequence").notNull(),reportJson:text("report_json").notNull(),checkedAt:integer("checked_at").notNull(),
});
export const deviceChannels = sqliteTable("device_channels", {
  deviceId:text("device_id").primaryKey().references(()=>devices.id),name:text("name").notNull(),channelId:text("channel_id"),
  state:text("state").notNull().default("pending"),nameAttempt:integer("name_attempt").notNull().default(0),error:text("error"),
  leaseToken:text("lease_token"),leaseUntil:integer("lease_until"),availableAt:integer("available_at").notNull().default(0),
  createdAt:integer("created_at").notNull(),updatedAt:integer("updated_at").notNull(),
},t=>[uniqueIndex("pc_channel_name").on(t.name),uniqueIndex("pc_channel_id").on(t.channelId)]);
export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(), eventId: text("event_id").notNull(), sessionId: text("session_id").notNull().references(() => sessions.id),
  deviceId: text("device_id").notNull().references(() => devices.id), state: text("state").notNull().default("queued"), prompt: text("prompt").notNull(),
  claimToken: text("claim_token"), turnId: text("turn_id"), error: text("error"), createdAt: integer("created_at").notNull(), updatedAt: integer("updated_at").notNull(),
}, t => [uniqueIndex("event_dedupe").on(t.eventId), index("device_jobs").on(t.deviceId, t.state),
  uniqueIndex("one_active_job_per_session").on(t.sessionId).where(sql`${t.state} IN ('queued', 'claimed', 'running', 'uncertain')`)]);
export const completions = sqliteTable("completions", {
  id: text("id").primaryKey(), sessionId: text("session_id").notNull().references(() => sessions.id), turnId: text("turn_id").notNull(), createdAt: integer("created_at").notNull(),
  deliveryBatch: text("delivery_batch"),
  replyEventId:text("reply_event_id"),
  confirmationRequested:integer("confirmation_requested").notNull().default(0),
  answerText:text("answer_text"),
}, t => [uniqueIndex("completion_dedupe").on(t.sessionId, t.turnId)]);
export const deliveries = sqliteTable("deliveries", {
  id: text("id").primaryKey(), sessionId: text("session_id").notNull().references(() => sessions.id), kind: text("kind").notNull(), text: text("text").notNull(),
  blocksJson: text("blocks_json"),
  completionId:text("completion_id").references(()=>completions.id),deletedAt:integer("deleted_at"),controlId:text("control_id"),
  questionId:text("question_id"),questionIndex:integer("question_index"),questionStatus:text("question_status"),
  state: text("state").notNull().default("pending"), slackTs: text("slack_ts"), createdAt: integer("created_at").notNull(),
  availableAt: integer("available_at").notNull(), updatedAt: integer("updated_at").notNull(), error: text("error"),
}, t => [index("delivery_queue").on(t.state, t.availableAt),
  index("delivery_updated").on(t.state, t.updatedAt)]);
export const controls = sqliteTable("controls", {
  id:text("id").primaryKey(),eventId:text("event_id").notNull(),sessionId:text("session_id").references(()=>sessions.id),deviceId:text("device_id").references(()=>devices.id),
  channelId:text("channel_id").notNull(),userId:text("user_id").notNull(),threadTs:text("thread_ts"),kind:text("kind").notNull(),args:text("args").notNull(),
  state:text("state").notNull().default("queued"),claimToken:text("claim_token"),resultText:text("result_text"),deliveryState:text("delivery_state").notNull().default("pending"),
  availableAt:integer("available_at").notNull().default(0),createdAt:integer("created_at").notNull(),updatedAt:integer("updated_at").notNull(),expiresAt:integer("expires_at").notNull(),
  registrationKey:text("registration_key"),turnId:text("turn_id"),deliveryId:text("delivery_id"),
},t=>[uniqueIndex("control_event").on(t.eventId),index("control_device").on(t.deviceId,t.state),index("control_delivery").on(t.deliveryState,t.availableAt)]);
export const activities = sqliteTable("activities", {
  sessionId:text("session_id").primaryKey().references(()=>sessions.id),registrationKey:text("registration_key").notNull(),
  turnId:text("turn_id"),source:text("source").notNull().default("auto"),jobId:text("job_id"),status:text("status").notNull().default(""),
  sequence:integer("sequence").notNull(),revision:integer("revision").notNull().default(1),expiresAt:integer("expires_at").notNull(),
  sentRevision:integer("sent_revision").notNull().default(0),sentAt:integer("sent_at").notNull().default(0),mayBeVisible:integer("may_be_visible").notNull().default(0),
  availableAt:integer("available_at").notNull().default(0),leaseToken:text("lease_token"),leaseUntil:integer("lease_until").notNull().default(0),error:text("error"),
});
export const reactions = sqliteTable("reactions", {
  eventId:text("event_id").primaryKey(),deliveryId:text("delivery_id").notNull().references(()=>deliveries.id),
  kind:text("kind").notNull(),registrationKey:text("registration_key").notNull(),state:text("state").notNull().default("pending"),
  createdAt:integer("created_at").notNull(),availableAt:integer("available_at").notNull().default(0),leaseUntil:integer("lease_until").notNull().default(0),error:text("error"),
});
export const shortcuts = sqliteTable("shortcuts", {
  id:text("id").primaryKey(),deliveryId:text("delivery_id").notNull().references(()=>deliveries.id),name:text("name").notNull(),
  desired:integer("desired").notNull().default(1),applied:integer("applied").notNull().default(0),
  availableAt:integer("available_at").notNull().default(0),leaseUntil:integer("lease_until").notNull().default(0),error:text("error"),
});
export const questionFrames=sqliteTable("question_frames",{
  sessionId:text("session_id").primaryKey().references(()=>sessions.id),registrationKey:text("registration_key").notNull(),
  sequence:integer("sequence").notNull(),updatedAt:integer("updated_at").notNull(),
});
export const threadNavigation=sqliteTable("thread_navigation",{
  sessionId:text("session_id").primaryKey().references(()=>sessions.id),latestMentionTs:text("latest_mention_ts"),latestMentionKey:text("latest_mention_key"),
  appliedKey:text("applied_key"),targetTs:text("target_ts"),verifiedAt:integer("verified_at").notNull().default(0),
  availableAt:integer("available_at").notNull().default(0),updatedAt:integer("updated_at").notNull().default(0),
  leaseToken:text("lease_token"),leaseUntil:integer("lease_until").notNull().default(0),error:text("error"),
});
export const attachments=sqliteTable("attachments",{
 id:text("id").primaryKey(),sessionId:text("session_id").notNull().references(()=>sessions.id),deviceId:text("device_id").notNull().references(()=>devices.id),
 turnId:text("turn_id").notNull(),registrationKey:text("registration_key").notNull(),jobId:text("job_id"),channelId:text("channel_id").notNull(),threadTs:text("thread_ts").notNull(),
 position:integer("position").notNull(),filename:text("filename").notNull(),size:integer("size").notNull(),digest:text("digest").notNull(),state:text("state").notNull(),
 fileId:text("file_id"),uploadUrl:text("upload_url"),permalink:text("permalink"),slackTs:text("slack_ts"),error:text("error"),createdAt:integer("created_at").notNull(),updatedAt:integer("updated_at").notNull(),
},t=>[uniqueIndex("attachment_position").on(t.sessionId,t.turnId,t.position)]);
export const questions=sqliteTable("questions",{
  id:text("id").primaryKey(),sessionId:text("session_id").notNull().references(()=>sessions.id),deviceId:text("device_id").notNull().references(()=>devices.id),
  registrationKey:text("registration_key").notNull(),requestJson:text("request_json").notNull(),state:text("state").notNull().default("pending"),
  questionIndex:integer("question_index").notNull().default(0),answersJson:text("answers_json").notNull().default("[]"),
  createdAt:integer("created_at").notNull(),updatedAt:integer("updated_at").notNull(),closedAt:integer("closed_at"),
},t=>[uniqueIndex("one_open_question").on(t.sessionId).where(sql`${t.state} IN ('pending','answering','uncertain')`)]);
export const questionReplies=sqliteTable("question_replies",{
  id:text("id").primaryKey(),eventId:text("event_id").notNull(),questionId:text("question_id").notNull().references(()=>questions.id),questionIndex:integer("question_index").notNull(),
  value:text("value").notNull(),state:text("state").notNull().default("queued"),claimToken:text("claim_token"),
  result:text("result"),createdAt:integer("created_at").notNull(),updatedAt:integer("updated_at").notNull(),
},t=>[uniqueIndex("question_reply_event").on(t.eventId),uniqueIndex("one_question_reply").on(t.questionId,t.questionIndex).where(sql`${t.state} IN ('queued','claimed','submitted','uncertain')`)]);

export const eventBindings = sqliteTable("event_bindings", {
  id: text("id").primaryKey(), deviceId: text("device_id").notNull().references(() => devices.id),
  sessionId: text("session_id").notNull().references(() => sessions.id),
  registrationKey: text("registration_key").notNull(), alias: text("alias").notNull(), mention: text("mention").notNull(),
  createdAt: integer("created_at").notNull(), revokedAt: integer("revoked_at"),
}, t => [index("event_binding_alias").on(t.deviceId, t.alias),
  uniqueIndex("active_event_alias").on(t.deviceId, t.alias).where(sql`${t.revokedAt} IS NULL`)]);

export const externalEvents = sqliteTable("external_events", {
  id: text("id").primaryKey(), bindingId: text("binding_id").notNull().references(() => eventBindings.id),
  sessionId: text("session_id").notNull().references(() => sessions.id),
  runId: text("run_id").notNull(), eventKey: text("event_key").notNull(), payload: text("payload").notNull(),
  state: text("state").notNull().default("pending"), createdAt: integer("created_at").notNull(),
  availableAt: integer("available_at").notNull(), updatedAt: integer("updated_at").notNull(), error: text("error"),
}, t => [uniqueIndex("external_event_dedupe").on(t.sessionId, t.runId, t.eventKey),
  index("external_event_queue").on(t.state, t.availableAt),
  index("external_event_updated").on(t.state, t.updatedAt),
  index("external_event_binding").on(t.bindingId, t.state)]);
