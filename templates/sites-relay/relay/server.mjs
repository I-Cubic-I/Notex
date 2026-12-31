import {isDiagram,prepareDiagrams,retryImage,slackBlocks} from './diagram-delivery.mjs';
import { boundedText, isAdmin, sameOrigin, sha256, randomToken, verifySlack, equal } from './security.mjs';
import { hasRecentHeartbeat } from './presence.mjs';
import { slackTransport, slackReady as ready, slackPolicy, normalizeMention, allowedChannel,channelCommandHelp } from './ingress.mjs';
import { DeviceChannels, perPcChannels } from './channels.mjs';
import {ControlQueue,disconnectJobs,parseCommand} from './commands.mjs';
import {normalizeCommand} from './ingress.mjs';
import {renderCompletion,withoutTables} from './report.mjs';
import {ActivityQueue} from './activity.mjs';
import {EventQueue} from './events.mjs';
import {ThreadNavigation} from './thread-navigation.mjs';
import {ThreadButtons,threadBlocks} from './thread-buttons.mjs';
import {ReactionQueue} from './reactions.mjs';
import {QuestionQueue} from './questions.mjs';
import {AttachmentQueue} from './attachments.mjs';
import {recordDiagnostic} from './diagnostics.mjs';
import {parseConfirmation} from './confirmation.mjs';
import {MessageReferences,referencedRequest,MAX_PROMPT} from './message-references.mjs';

const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/;
const validText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const response = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const failure = (error, status = 400) => response({ error }, status);
const sql = (db, query, ...values) => db.prepare(query).bind(...values);
const all = async statement => (await statement.all()).results;

export class Relay {
  /**
   * @param {object} env
   * @param {{now?: () => number, sleep?: (ms: number) => Promise<void>, renderDiagram?: (code: string) => Promise<Uint8Array>, fetch?: typeof globalThis.fetch}} [options] */
  constructor(env, { now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), renderDiagram, fetch = (...args) => globalThis.fetch(...args) } = {}) {
    this.renderDiagram = renderDiagram;
    this.sleep = sleep;
    this.env = env; this.db = env.DB; this.now = now; this.fetch = fetch;
    this.channels = new DeviceChannels({db:this.db,env,now,fetch:(...args)=>this.fetch(...args)});
    this.controls = new ControlQueue({db:this.db,env,now,fetch:(...args)=>this.fetch(...args)});
    this.activities = new ActivityQueue({db:this.db,env,now,fetch:(...args)=>this.fetch(...args)});
    this.questions = new QuestionQueue({db:this.db,env,now,fetch:(...args)=>this.fetch(...args)});
    this.buttons = new ThreadButtons({db:this.db,env,now,controls:this.controls});
    this.navigation = new ThreadNavigation({db:this.db,env,now,fetch:(...args)=>this.fetch(...args)});
    this.events = new EventQueue({db:this.db,env,now,fetch:(...args)=>this.fetch(...args),navigation:this.navigation});
    this.reactions = new ReactionQueue({db:this.db,env,now,fetch:(...args)=>this.fetch(...args),controls:this.controls,questions:this.questions});
    this.references = new MessageReferences({env,fetch:(...args)=>this.fetch(...args)});
    this.attachments = new AttachmentQueue({db:this.db,env,now,fetch:(...args)=>this.fetch(...args)});
  }
  async policy() {
    const rows=await all(sql(this.db,`SELECT c.channel_id FROM device_channels c JOIN devices d ON d.id=c.device_id WHERE c.state='ready' AND d.revoked=0
      UNION SELECT s.channel_id FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.channel_id!='' AND d.revoked=0`));
    const policy=slackPolicy(this.env),ids=rows.map(row=>row.channel_id).filter(id=>id!==policy.channelId);
    return ids.length?{...policy,channelIds:ids}:policy;
  }
  async device(request) {
    const token = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (!token) return null;
    return sql(this.db, 'SELECT * FROM devices WHERE token_hash = ? AND revoked = 0', await sha256(token)).first();
  }
  async handle(request) {
    const path = new URL(request.url).pathname;
    try {
      if (path === '/api/relay/identity' && request.method === 'GET') return response({
        userId: request.headers.get('oai-authenticated-user-id'), admin: isAdmin(request, this.env),
        configured: Boolean(this.env.NOTEX_ADMIN_USER_ID || this.env.NOTEX_ADMIN_EMAIL), slackConfigured: ready(this.env),
      });
      if (!this.db) return failure('database_unavailable', 503);
      if (path === '/slack/events' || path === '/slack/commands') return await this.slackEvent(request, path);
      if (path.startsWith('/api/relay/admin/')) {
        if (!isAdmin(request, this.env)) return failure('admin_required', 403);
        if (request.method !== 'GET' && !sameOrigin(request)) return failure('origin_required', 403);
        return await this.admin(request, path.slice('/api/relay/admin/'.length));
      }
      if (path.startsWith('/api/relay/receiver/')) return await this.receiver(request,path.slice('/api/relay/receiver/'.length));
      if (path === '/api/relay/device/enroll' && request.method === 'POST') {
        const { code } = JSON.parse(await boundedText(request, 4096));
        if (!/^[a-f0-9]{64}$/.test(code || '')) return failure('invalid_pairing_code');
        const token = randomToken();
        const device = await sql(this.db, `UPDATE devices SET token_hash = ?, pairing_hash = NULL, pairing_expires = NULL, last_seen = ?
          WHERE pairing_hash = ? AND pairing_expires > ? AND revoked = 0 AND token_hash IS NULL RETURNING id, name`,
        await sha256(token), this.now(), await sha256(code), this.now()).first();
        return device ? response({ ...device, token }, 201) : failure('pairing_expired_or_used', 401);
      }
      const device = await this.device(request);
      if (!device) return failure('device_required', 401);
      if (request.method !== 'POST') return failure('method_not_allowed', 405);
      const data = JSON.parse(await boundedText(request));
      if (path === '/api/relay/device/channel') {
        if (!/^C[A-Z0-9]+$/.test(data.channelId || '')) return failure('invalid_channel');
        // A PC can reconcile only its own planned, bot-owned public channel.
        return await this.channels.resolve(device.id, data.channelId)
          ? response({ ok: true }) : failure('channel_not_verified', 409);
      }
      if (path === '/api/relay/device/poll') return await this.poll(device,data);
      if (path === '/api/relay/device/events') {
        const result=await this.events.handle(device,data);
        return response(result.body,result.status);
      }
      if (path === '/api/relay/device/diagnostics') return await recordDiagnostic(this.db,device,data,this.now())?response({ok:true}):failure('invalid_diagnostic');
      if (path === '/api/relay/device/attachments') {const result=await this.attachments.handle(device,data);return result?response(result):failure('invalid_attachment',403);}
      if (path === '/api/relay/device/questions') return await this.questions.sync(device,data)?response({ok:true}):failure('invalid_questions');
      if (path === '/api/relay/device/answer') return await this.questions.result(device,data)?response({ok:true}):failure('invalid_answer',403);
      if (path === '/api/relay/device/control') return await this.controls.complete(device,data)?response({ok:true}):failure('invalid_control_result',403);
      if (path === '/api/relay/device/activity') return await this.activities.accept(device,data)?response({ok:true}):failure('invalid_activity',403);
      if (path === '/api/relay/device/sessions') return await this.registerSession(device, data);
      if (path === '/api/relay/device/job') return await this.jobUpdate(device, data);
      if (path === '/api/relay/device/completions') return await this.complete(device, data);
      return failure('not_found', 404);
    } catch (error) {
      if (error instanceof SyntaxError) return failure('invalid_json');
      if (error.message === 'body_too_large') return failure('body_too_large', 413);
      return failure('relay_unavailable', 503);
    }
  }
  async admin(request, action) {
    if (action === 'snapshot' && request.method === 'GET') {
      return response({ now: this.now(), slackConfigured: ready(this.env), slackTransport:slackTransport(this.env),
        receivers: await all(sql(this.db, 'SELECT id,name,created_at,last_seen,revoked,socket_connected,pending_count,failed_count,token_hash IS NOT NULL AS paired FROM receivers ORDER BY created_at DESC')),
        devices: await all(sql(this.db, `SELECT d.id,d.name,d.created_at,d.last_seen,d.revoked,d.local_reconnect,d.token_hash IS NOT NULL AS paired,
          c.name AS channel_name,c.channel_id,c.state AS channel_state,c.error AS channel_error,h.report_json AS diagnostic_json,h.checked_at AS diagnostic_checked_at FROM devices d LEFT JOIN device_channels c ON c.device_id=d.id LEFT JOIN device_diagnostics h ON h.device_id=d.id ORDER BY d.created_at DESC`)),
        sessions: await all(sql(this.db, 'SELECT * FROM sessions ORDER BY created_at DESC LIMIT 200')),
        jobs: await all(sql(this.db, 'SELECT id, session_id, device_id, state, turn_id, error, created_at, updated_at FROM jobs ORDER BY created_at DESC LIMIT 100')),
        deliveries: await all(sql(this.db, 'SELECT id, session_id, kind, state, error, updated_at FROM deliveries WHERE state != ? ORDER BY created_at DESC LIMIT 100', 'sent')) });
    }
    if (request.method !== 'POST') return failure('method_not_allowed', 405);
    const data = JSON.parse(await boundedText(request, 8192));
    if(action==='retry-channel') {
      if(!ID.test(data.id||''))return failure('invalid_device');
      return await this.channels.retry(data.id)?response({ok:true}):failure('channel_not_retryable',409);
    }
    if(action==='resolve-channel') {
      if(!ID.test(data.id||'') || !/^C[A-Z0-9]+$/.test(data.channelId||''))return failure('invalid_channel');
      return await this.channels.resolve(data.id,data.channelId)?response({ok:true}):failure('channel_not_verified',409);
    }
    if (action === 'pair-receiver') {
      if (!validText(data.name,80)) return failure('invalid_receiver_name');
      const id=crypto.randomUUID(),code=randomToken(),expiresAt=this.now()+10*60_000;
      await sql(this.db,'INSERT INTO receivers(id,name,pairing_hash,pairing_expires,created_at) VALUES(?,?,?,?,?)',id,data.name.trim(),await sha256(code),expiresAt,this.now()).run();
      return response({id,code,expiresAt},201);
    }
    if (action === 'revoke-receiver') {
      if (!ID.test(data.id||'')) return failure('invalid_receiver');
      await sql(this.db,'UPDATE receivers SET revoked=1,token_hash=NULL,pairing_hash=NULL,socket_connected=0 WHERE id=?',data.id).run();
      return response({ok:true});
    }
    if (action === 'pair') {
      if (!validText(data.name, 80)) return failure('invalid_device_name');
      const id = crypto.randomUUID(), code = randomToken(), expiresAt = this.now() + 10 * 60_000;
      await sql(this.db, 'INSERT INTO devices(id, name, pairing_hash, pairing_expires, created_at) VALUES(?,?,?,?,?)',
        id, data.name.trim(), await sha256(code), expiresAt, this.now()).run();
      return response({ id, code, expiresAt }, 201);
    }
    if (action === 'revoke') {
      if (!ID.test(data.id || '')) return failure('invalid_device');
      await this.db.batch([
        sql(this.db, 'UPDATE devices SET revoked = 1, token_hash = NULL, pairing_hash = NULL WHERE id = ?', data.id),
        sql(this.db, "UPDATE sessions SET mode = 'off' WHERE device_id = ?", data.id),
        sql(this.db, "UPDATE jobs SET state = 'cancelled', updated_at = ? WHERE device_id = ? AND state = 'queued'", this.now(), data.id),
      ]);
      return response({ ok: true });
    }
    if (action === 'resolve-job') {
      if (!ID.test(data.id || '') || data.confirmedStopped !== true) return failure('confirm_pc_state_required');
      // Releases routing only. It cannot cancel a Codex turn on a PC.
      await sql(this.db, "UPDATE jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state IN ('claimed','running','uncertain','queued')", this.now(), data.id).run();
      return response({ ok: true });
    }
    return failure('not_found', 404);
  }
  async registerSession(device, data) {
    if (!ID.test(data.conversationId || '') || !validText(data.title, 100) || !['watch','once','mute','off'].includes(data.mode)) return failure('invalid_session');
    if (!ready(this.env)) return failure('slack_not_configured', 503);
    if(data.pinnedTurnId!==undefined&&!ID.test(data.pinnedTurnId))return failure('invalid_turn');
    const existing = await sql(this.db, 'SELECT * FROM sessions WHERE device_id = ? AND conversation_id = ?', device.id, data.conversationId).first();
    const channel=await this.channels.ensure(device);
    const channelId=perPcChannels(this.env)?(channel?.state==='ready'?channel.channel_id:''):this.env.SLACK_CHANNEL_ID;
    const id = existing?.id || crypto.randomUUID(), now = this.now(),registrationKey=crypto.randomUUID();
    const rootBlocks=slackTransport(this.env)==='socket'?JSON.stringify(threadBlocks(data.title,device.name,data.mode,0)):null;
    const rootText = `*${escape(data.title)}*\nPC: ${escape(device.name)}\n이 스레드에서 봇을 멘션하면 이 PC의 Codex 대화로 전달됩니다.`;
    await this.db.batch([
      ...(data.localReconnect===true?[sql(this.db,'UPDATE devices SET local_reconnect=1 WHERE id=? AND revoked=0',device.id)]:[]),
      sql(this.db, `INSERT INTO sessions(id, device_id, conversation_id, title, channel_id, mode, created_at,registration_key,once_turn_id) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(device_id, conversation_id) DO UPDATE SET title=excluded.title, mode=excluded.mode,registration_key=excluded.registration_key,once_turn_id=excluded.once_turn_id,
          connection_revision=CASE WHEN sessions.mode='off' THEN sessions.mode_revision+1 ELSE sessions.connection_revision END,
          mode_revision=sessions.mode_revision+1`,
      id, device.id, data.conversationId, data.title, channelId, data.mode, now,registrationKey,data.mode==='once'?data.pinnedTurnId??null:null),
      sql(this.db, `INSERT OR IGNORE INTO deliveries(id,session_id,kind,text,blocks_json,created_at,available_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`,
        `root:${id}`, id, 'root', rootText, rootBlocks, now, now, now),
      ...(data.mode==='off'?disconnectJobs(this.db,id,registrationKey,now):[]),
    ]);
    const updated=await sql(this.db,'SELECT mode_revision,connection_revision,registration_key FROM sessions WHERE id=?',id).first();
    if(updated?.registration_key!==registrationKey)return failure('session_changed',409);
    return response({ id, conversationId: data.conversationId, mode: data.mode, rootTs: existing?.root_ts ?? null,registrationKey,modeRevision:updated.mode_revision,
      ...(data.localReconnect===true?{connectionRevision:updated.connection_revision}:{}) });
  }
  async poll(device,data={}) {
    // This capability is scoped to the authenticated PC. A legacy agent
    // resuming after a rollback retains Slack-based reconnection.
    await sql(this.db,'UPDATE devices SET last_seen=?,local_reconnect=? WHERE id=? AND revoked=0',
      this.now(),Number(data.localReconnect===true),device.id).run();
    const jobs = await all(sql(this.db, "SELECT * FROM jobs WHERE device_id = ? AND state IN ('claimed','running','uncertain') ORDER BY created_at LIMIT 50", device.id));
    const next = await sql(this.db, `UPDATE jobs SET state = 'claimed', claim_token = ?, updated_at = ?
      WHERE id = (SELECT j.id FROM jobs j JOIN sessions s ON s.id=j.session_id WHERE j.device_id=? AND j.state='queued' AND s.mode != 'off' ORDER BY j.created_at LIMIT 1)
      AND state='queued' RETURNING *`, randomToken(), this.now(), device.id).first();
    if (next) jobs.push(next);
    const sessions = await all(sql(this.db, 'SELECT id, conversation_id, title, mode, root_ts,registration_key,once_turn_id,mode_revision,connection_revision FROM sessions WHERE device_id = ?', device.id));
    const pending=await sql(this.db, `SELECT 1 AS found FROM deliveries d JOIN sessions s ON s.id=d.session_id
      WHERE s.device_id=? AND d.state IN ('pending','sending') LIMIT 1`,device.id).first();
    const controls=[1,2].includes(data.controlsVersion)?await this.controls.poll(device,data.controlsVersion):[];
    const questionReplies=await this.questions.poll(device,data.questionsVersion);
    const receiptIds=Array.isArray(data.pendingCompletions)?data.pendingCompletions.slice(0,50).filter(id=>typeof id==='string'&&ID.test(id)):[];
    const receipts=receiptIds.length?await all(sql(this.db,`SELECT id,session_id,turn_id FROM jobs
      WHERE device_id=? AND state='completed' AND id IN (${receiptIds.map(()=>'?').join(',')})`,device.id,...receiptIds)):undefined;
    return response({ jobs, sessions, controls, questionReplies, receipts, pollAfterMs: 10_000, hasPendingDeliveries: Boolean(pending)||controls.length>0||questionReplies.length>0 });
  }
  async jobUpdate(device, data) {
    if (!ID.test(data.id || '') || !/^[a-f0-9]{64}$/.test(data.claimToken || '')) return failure('invalid_job');
    const job = await sql(this.db, 'SELECT * FROM jobs WHERE id=? AND device_id=?', data.id, device.id).first();
    if (!job || !equal(job.claim_token, data.claimToken)) return failure('job_not_owned', 403);
    if (data.state === 'running') {
      if (!['claimed','running'].includes(job.state)) return failure('job_not_active', 409);
      if (data.turnId && !ID.test(data.turnId)) return failure('invalid_turn');
      if (job.turn_id && data.turnId !== job.turn_id) return failure('turn_mismatch', 409);
      const running=await sql(this.db, "UPDATE jobs SET state='running', turn_id=COALESCE(turn_id,?), updated_at=? WHERE id=? AND state IN ('claimed','running') RETURNING id",
        data.turnId || null, this.now(), job.id).first();
      if(!running)return failure('job_not_active',409);
    } else if (['failed','uncertain'].includes(data.state)) {
      if (!['claimed','running','uncertain',data.state].includes(job.state)) return failure('job_not_active', 409);
      const code = /^[A-Z_a-z0-9]{1,80}$/.test(data.error || '') ? data.error : 'execution_unconfirmed';
      await sql(this.db, "UPDATE jobs SET state=?, error=?, updated_at=? WHERE id=? AND state IN ('claimed','running','uncertain')", data.state, code, this.now(), job.id).run();
    } else return failure('invalid_job_state');
    return response({ ok: true });
  }
  async complete(device, data) {
    if (!ID.test(data.sessionId || '') || !ID.test(data.turnId || '') || !validText(data.text, 100_000)) return failure('invalid_completion');
    const answer=parseConfirmation(data.text);
    if(!validText(answer.text,100_000))return failure('invalid_completion');
    const session = await sql(this.db, 'SELECT * FROM sessions WHERE id=? AND device_id=?', data.sessionId, device.id).first();
    if (!session) return failure('session_not_owned', 403);
    const completionId = `${session.id}:${data.turnId}`;
    if (await sql(this.db, 'SELECT id FROM completions WHERE id=?', completionId).first()) return response({ ok:true, duplicate:true });
    let job;
    if (data.jobId) {
      if(session.mode==='off')return failure('session_not_active',409);
      job = await sql(this.db, 'SELECT * FROM jobs WHERE id=? AND device_id=? AND session_id=?', data.jobId, device.id, session.id).first();
      if (!job || !equal(job.claim_token, data.claimToken) || job.turn_id !== data.turnId || job.state !== 'running') return failure('completion_job_mismatch', 409);
    } else if (!['once','watch'].includes(session.mode)||(session.mode==='once'&&session.once_turn_id&&session.once_turn_id!==data.turnId)) return response({ ok:true, suppressed:true });
    const request=typeof data.request==='string'&&data.request.length<=MAX_PROMPT?data.request:'';
    let requestReferences=[];
    // These are display links on an already completed PC request. A lookup
    // failure must not suppress the completion or fabricate a reference.
    if(!job&&request)try{requestReferences=await this.references.resolve(request,session);}catch{}
    const parts=renderCompletion({text:answer.text,inputMessages:request?[request]:[]},
      this.env.SLACK_OWNER_USER_ID,{includeRequest:!job,requestReferences});
    // Freeze both formatting and chunk boundaries in the same transaction as
    // completion dedupe. Concurrent retries may not append different chunks.
    const now=this.now(),deliveryBatch=crypto.randomUUID();
    await this.db.batch([
      sql(this.db, `INSERT OR IGNORE INTO completions(id,session_id,turn_id,created_at,delivery_batch,confirmation_requested,answer_text) SELECT ?,?,?,?,?,?,? WHERE ${job
        ? "EXISTS(SELECT 1 FROM jobs j JOIN sessions s ON s.id=j.session_id WHERE j.id=? AND j.state='running' AND j.turn_id=? AND s.mode!='off')"
        : `EXISTS(SELECT 1 FROM sessions s WHERE s.id=? AND s.mode IN ('watch','once') AND (s.mode!='once' OR s.once_turn_id IS NULL OR s.once_turn_id=?)
            AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.session_id=s.id AND j.turn_id=? AND j.error='session_registration_changed'))`}`,
        completionId, session.id, data.turnId, now,deliveryBatch,Number(answer.confirmationRequested),answer.confirmationRequested?answer.text:null, ...(job?[job.id,data.turnId]:[session.id,data.turnId,data.turnId])),
      ...parts.map((part,i) => sql(this.db, `INSERT OR IGNORE INTO deliveries(id,session_id,kind,text,blocks_json,created_at,available_at,updated_at,completion_id)
        SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM completions WHERE id=? AND delivery_batch=?)`,
        `${completionId}:${String(i).padStart(4,'0')}`, session.id, 'report',part.text,JSON.stringify(part.blocks),now,now,now,completionId,completionId,deliveryBatch)),
      ...(job ? [sql(this.db, "UPDATE jobs SET state='completed', updated_at=? WHERE id=? AND state='running' AND EXISTS(SELECT 1 FROM completions WHERE id=?)", now, job.id,completionId)] : []),
      ...(!job && session.mode==='once' ? [sql(this.db, "UPDATE sessions SET mode='mute',mode_revision=mode_revision+1 WHERE id=? AND mode='once' AND EXISTS(SELECT 1 FROM completions WHERE id=? AND delivery_batch=?)", session.id,completionId,deliveryBatch)] : []),
    ]);
    return response({ ok:true });
  }
  async slackEvent(request, path) {
    if(slackTransport(this.env)!=='http') return failure('http_ingress_disabled',404);
    if (request.method!=='POST') return failure('method_not_allowed',405);
    const body = await boundedText(request, 128*1024);
    if (!await verifySlack(request,body,this.env.SLACK_SIGNING_SECRET,this.now())) return failure('invalid_slack_signature',401);
    if (path === '/slack/commands') {
      const p=new URLSearchParams(body);
      const policy=await this.policy();
      if (p.get('team_id')!==policy.teamId || p.get('user_id')!==policy.ownerUserId || !allowedChannel(policy,p.get('channel_id'))) return response({ response_type:'ephemeral',text:'이 계정 또는 채널에는 접근 권한이 없습니다.' });
      if(p.get('command')!==policy.command) return failure('unknown_command');
      const input=String(p.get('text')||'').trim();
      if(input!==''&&input!=='list')return response({response_type:'ephemeral',text:channelCommandHelp(policy.command)});
      if(input==='list') {
        const accepted=await this.acceptCommand({type:'notex_command',event_id:'command-'+await sha256(body),team_id:p.get('team_id'),user_id:p.get('user_id'),channel_id:p.get('channel_id'),command:p.get('command'),text:p.get('text')||''});
        if(!accepted.ok)return response({response_type:'ephemeral',text:'명령 형식을 확인해 주세요.'});
        return response({response_type:'ephemeral',text:'대화 목록 조회를 접수했습니다. 이 채널에 본인만 볼 수 있는 결과를 보냅니다.'});
      }
      const devices=await all(sql(this.db,'SELECT name,last_seen FROM devices WHERE revoked=0 AND token_hash IS NOT NULL'));
      return response({response_type:'ephemeral', text: devices.length ? devices.map(d=>`${d.name}: ${hasRecentHeartbeat(d.last_seen,this.now())?'연결됨':'오프라인'}`).join('\n') : '등록된 PC가 없습니다. Notex Relay 관리 화면에서 PC를 등록해 주세요.'});
    }
    const payload=JSON.parse(body);
    if (payload.type==='url_verification') return response({challenge:payload.challenge});
    return await this.acceptSlackEvent(payload);
  }
  async receiver(request,action) {
    if(request.method!=='POST') return failure('method_not_allowed',405);
    if(slackTransport(this.env)!=='socket') return failure('socket_ingress_disabled',409);
    if(action==='enroll') {
      const {code}=JSON.parse(await boundedText(request,4096));
      if(!/^[a-f0-9]{64}$/.test(code||'')) return failure('invalid_pairing_code');
      const token=randomToken();
      const row=await sql(this.db,`UPDATE receivers SET token_hash=?,pairing_hash=NULL,pairing_expires=NULL
        WHERE pairing_hash=? AND pairing_expires>? AND revoked=0 AND token_hash IS NULL RETURNING id,name`,await sha256(token),await sha256(code),this.now()).first();
      return row?response({...row,token},201):failure('pairing_expired_or_used',401);
    }
    const token=request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const receiver=token && await sql(this.db,'SELECT id FROM receivers WHERE token_hash=? AND revoked=0',await sha256(token)).first();
    if(!receiver) return failure('receiver_required',401);
    const data=JSON.parse(await boundedText(request,128*1024));
    if(!ready(this.env)) return failure('slack_not_configured',503);
    if(action==='heartbeat') {
      if(typeof data.connected!=='boolean' || !Number.isSafeInteger(data.pending) || data.pending<0 || data.pending>10000 ||
        !Number.isSafeInteger(data.failed) || data.failed<0 || data.failed>100000) return failure('invalid_receiver_status');
      await sql(this.db,'UPDATE receivers SET last_seen=?,socket_connected=?,pending_count=?,failed_count=? WHERE id=? AND revoked=0',this.now(),Number(data.connected),data.pending,data.failed,receiver.id).run();
      const devices=await all(sql(this.db,'SELECT name,last_seen FROM devices WHERE revoked=0 AND token_hash IS NOT NULL'));
      return response({ok:true,policy:await this.policy(),statusText:devices.length?devices.map(d=>`${d.name}: ${hasRecentHeartbeat(d.last_seen,this.now())?'연결됨':'오프라인'}`).join('\n').slice(0,2500):'등록된 PC가 없습니다.'});
    }
    if(action==='event'&&data?.type==='notex_action')return response({ok:true,...(await this.buttons.accept(data)?{}:{ignored:true})});
    if(action==='event') return data.type==='notex_command'?await this.acceptCommand(data):await this.acceptSlackEvent(data);
    return failure('not_found',404);
  }
  async acceptCommand(payload) {
    const command=normalizeCommand(payload,await this.policy());
    if(!command)return failure('invalid_command',403);
    await this.controls.enqueue({eventId:command.event_id,channel:command.channel_id,user:command.user_id,command:parseCommand(command.text,{slash:true})});
    return response({ok:true});
  }
  async acceptSlackEvent(payload) {
    if(payload?.event?.type==='reaction_added')return response({ok:true,...(!ready(this.env)||!await this.reactions.accept(payload)?{ignored:true}:{})});
    if(!ready(this.env) || !normalizeMention(payload,slackPolicy(this.env),{checkChannel:false})) return response({ok:true,ignored:true});
    const e=payload.event;
    const session=await sql(this.db, 'SELECT s.* FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.channel_id=? AND s.root_ts=? AND d.revoked=0',e.channel,e.thread_ts).first();
    if(!session) return response({ok:true,ignored:true});
    if(session.mode!=='off')await this.navigation.mention(session,e.ts).catch(()=>{});
    let prompt=e.text.replaceAll(`<@${this.env.SLACK_BOT_USER_ID}>`,'').trim();
    if(!prompt) return response({ok:true});
    const command=parseCommand(prompt);
    if(session.mode==='off'&&!['list','watch','once','mute','off','unlock','help'].includes(command?.kind))return response({ok:true,ignored:true});
    if(command){await this.controls.enqueue({eventId:payload.event_id,channel:e.channel,user:e.user,thread:e.thread_ts,command,session});return response({ok:true});}
    if(await this.questions.mention(session,payload,prompt))return response({ok:true});
    if(await sql(this.db,'SELECT id FROM jobs WHERE event_id=?',payload.event_id).first())return response({ok:true});
    if(await sql(this.db,"SELECT id FROM jobs WHERE session_id=? AND state IN ('queued','claimed','running','uncertain')",session.id).first())return this.rejectMention(payload,session,prompt,'session_busy');
    try{
      prompt=referencedRequest(prompt,await this.references.resolve(prompt,session));
      if(prompt.length>MAX_PROMPT)return this.rejectMention(payload,session,e.text,'reference_too_large');
    }catch(error){
      const code=['reference_outside_thread','too_many_references'].includes(error.message)?error.message:'reference_unavailable';
      return this.rejectMention(payload,session,e.text,code);
    }
    const now=this.now();
    // Revalidate the grant after network reads. A disconnect/reconnect or PC
    // revocation while resolving a message must not authorize stale work.
    const inserted=await sql(this.db, `INSERT OR IGNORE INTO jobs(id,event_id,session_id,device_id,prompt,created_at,updated_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=? AND s.registration_key=? AND s.mode!='off' AND d.revoked=0) RETURNING id`,
      crypto.randomUUID(),payload.event_id,session.id,session.device_id,prompt,now,now,session.id,session.registration_key).first();
    if(!inserted && !await sql(this.db,'SELECT id FROM jobs WHERE event_id=?',payload.event_id).first()) {
      return this.rejectMention(payload,session,e.text,'session_busy');
    }
    return response({ok:true});
  }
  async rejectMention(payload,session,prompt,code){
    const messages={session_busy:'이 대화에 처리 중이거나 확인이 필요한 요청이 있습니다. 기존 작업을 확인한 뒤 다시 요청해 주세요.',
      reference_outside_thread:'같은 워크스페이스의 이 대화 스레드에 있는 메시지만 인용할 수 있습니다. 링크를 확인해 다시 요청해 주세요.',
      reference_unavailable:'인용할 Slack 메시지를 읽지 못해 작업을 시작하지 않았습니다. 메시지와 봇 접근 권한을 확인한 뒤 다시 요청해 주세요.',
      too_many_references:'메시지 링크는 한 요청에 최대 4개까지 인용할 수 있습니다. 링크를 줄여 다시 요청해 주세요.',
      reference_too_large:'요청과 인용 내용을 합쳐 20,000자를 초과하여 작업을 시작하지 않았습니다. 인용할 메시지를 줄여 다시 요청해 주세요.'};
    const now=this.now(),id=crypto.randomUUID();
    await this.db.batch([
      sql(this.db,`INSERT OR IGNORE INTO jobs(id,event_id,session_id,device_id,state,prompt,error,created_at,updated_at)
        SELECT ?,?,?,?,'rejected',?,?,?,? WHERE EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=? AND s.registration_key=? AND s.mode!='off' AND d.revoked=0)`,
        id,payload.event_id,session.id,session.device_id,prompt,code,now,now,session.id,session.registration_key),
      sql(this.db,`INSERT OR IGNORE INTO deliveries(id,session_id,kind,text,created_at,available_at,updated_at)
        SELECT ?,?,'notice',?,?,?,? WHERE EXISTS(SELECT 1 FROM jobs WHERE id=?)`,
        'rejected:'+payload.event_id,session.id,messages[code],now,now,now,id),
    ]);
    return response({ok:true});
  }
  async flush(limit=4) {
    if(!this.db || !ready(this.env)) return;
    await this.reactions.flush(limit);
    await this.controls.flush(limit);
    await this.questions.prepare();
    if(perPcChannels(this.env)) {
      // Enrollment must return its one-time token even if channel setup fails.
      const devices=await all(sql(this.db,`SELECT d.id,d.name FROM devices d LEFT JOIN device_channels c ON c.device_id=d.id
        WHERE d.revoked=0 AND d.token_hash IS NOT NULL AND c.device_id IS NULL LIMIT 10`));
      for(const device of devices)await this.channels.ensure(device);
      await this.channels.flush();
      await sql(this.db,`UPDATE sessions SET channel_id=(SELECT c.channel_id FROM device_channels c WHERE c.device_id=sessions.device_id AND c.state='ready')
        WHERE channel_id='' AND EXISTS(SELECT 1 FROM device_channels c JOIN devices d ON d.id=c.device_id WHERE c.device_id=sessions.device_id AND c.state='ready' AND d.revoked=0)`).run();
    }
    await sql(this.db, "UPDATE deliveries SET state='uncertain', error='send_interrupted' WHERE state='sending' AND updated_at < ?",this.now()-60_000).run();
    // Do not publish a progress snapshot after disconnect, deletion, or a new
    // registration. Mark it consumed so it cannot block later completion posts.
    await sql(this.db,`UPDATE deliveries SET state='sent',deleted_at=?,error='progress_cancelled' WHERE kind='progress' AND state='pending' AND NOT EXISTS(
      SELECT 1 FROM controls c JOIN sessions s ON s.id=c.session_id JOIN deliveries m ON m.id=c.delivery_id WHERE c.id=deliveries.control_id AND s.mode!='off' AND s.registration_key=c.registration_key AND m.deleted_at IS NULL)`,this.now()).run();
    for(let n=0;n<limit;n++) {
      const delivery=await sql(this.db, `UPDATE deliveries SET state='sending',updated_at=? WHERE id=(
        SELECT d.id FROM deliveries d JOIN sessions s ON s.id=d.session_id
        WHERE d.state='pending' AND d.available_at<=? AND s.channel_id!='' AND (d.kind='root' OR s.root_ts IS NOT NULL)
        AND EXISTS(SELECT 1 FROM devices pc WHERE pc.id=s.device_id AND pc.revoked=0)
        AND (d.kind='root' OR NOT EXISTS(SELECT 1 FROM deliveries earlier WHERE earlier.session_id=d.session_id AND earlier.state!='sent' AND NOT (earlier.kind='question' AND earlier.state IN ('failed','uncertain'))
          AND (earlier.kind='root' OR earlier.created_at<d.created_at OR (earlier.created_at=d.created_at AND earlier.id<d.id))))
        ORDER BY d.created_at,d.id LIMIT 1) AND state='pending' RETURNING *`,this.now(),this.now()).first();
      if(!delivery) break;
      const session=await sql(this.db,'SELECT * FROM sessions WHERE id=?',delivery.session_id).first();
      try {
        // Rows queued before rich-text support keep their original text payload.
        let queued=delivery.blocks_json?JSON.parse(delivery.blocks_json):undefined;
        if(delivery.kind==='report' && queued?.some(b=>isDiagram(b)&&!b.fileId)) {
          // No chat.postMessage has started. If the renderer is interrupted,
          // release the literal fallback after the lease instead of blocking
          // the thread forever behind an uncertain delivery.
          const until=this.now()+30000;
          const held=await sql(this.db,`UPDATE deliveries SET state='pending',available_at=?,blocks_json=?
            WHERE id=? AND state='sending' RETURNING id`,until,JSON.stringify(slackBlocks(queued,false)),delivery.id).first();
          if(!held) continue;
          queued=await prepareDiagrams(queued,this.attachments,this.renderDiagram);
          const claimed=await sql(this.db,`UPDATE deliveries SET state='sending',blocks_json=?,available_at=?,updated_at=?
            WHERE id=? AND state='pending' AND available_at=? RETURNING id`,
            JSON.stringify(queued),this.now(),this.now(),delivery.id,until).first();
          if(!claimed) continue;
        }
        const blocks=queued?.some(isDiagram)?slackBlocks(queued):queued;
        const r=await this.fetch('https://slack.com/api/chat.postMessage',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(15_000),
          headers:{'content-type':'application/json',authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`},
          body:JSON.stringify({channel:session.channel_id,text:delivery.text,...(delivery.kind!=='root'?{thread_ts:session.root_ts}:{}),
            ...(blocks?{blocks,mrkdwn:true}:{}),
            unfurl_links:false,unfurl_media:false,parse:'none'})});
        if(r.status===429) {
          const seconds=Number(r.headers.get('retry-after'));
          await sql(this.db,"UPDATE deliveries SET state='pending',available_at=?,error='rate_limited' WHERE id=?",this.now()+Math.max(1,Number.isFinite(seconds)?seconds:30)*1000,delivery.id).run();
          break;
        }
        if(!r.ok && r.status!==400) throw new Error('send_unconfirmed');
        const result=await r.json();
        // Only a definite rejection permits retrying with a simpler layout.
        const invalid=['invalid_blocks','invalid_blocks_format','invalid_attachments'].includes(result.error);
        const imageRejected=queued?.some(isDiagram) && (invalid ||
          ['invalid_slack_file','file_not_found','invalid_image','invalid_image_url','invalid_file_id'].includes(result.error));
        if(result.ok===false && delivery.kind==='report' &&
           (imageRejected || (invalid && blocks?.some(block=>block.type==='table')))){
          const retry=imageRejected && retryImage(queued,result);
          if(retry){
            // Make the wait durable before sleeping. If another flush wins the
            // claim after this deadline, the normal queue lock prevents duplicates.
            const now=this.now();
            await sql(this.db,`UPDATE deliveries SET state='pending',blocks_json=?,available_at=?,
              error='diagram_waiting_for_slack',updated_at=? WHERE id=? AND state='sending'`,
              JSON.stringify(retry.blocks),now+retry.delay,now,delivery.id).run();
            if(n+1<limit) await this.sleep(Math.max(0,now+retry.delay-this.now()));
            continue;
          }
          if(imageRejected) console.warn('notex_diagram: image block rejected',result.error);
          const fallback=imageRejected?slackBlocks(queued,false):withoutTables(blocks);
          await sql(this.db,"UPDATE deliveries SET state='pending',blocks_json=?,updated_at=? WHERE id=? AND state='sending'",
            JSON.stringify(fallback),this.now(),delivery.id).run();
          continue;
        }
        if(!r.ok) throw new Error('send_unconfirmed');
        if(result.ok!==true) {
          await sql(this.db,"UPDATE deliveries SET state='failed',error=? WHERE id=?", /^[a-z_]{1,80}$/.test(result.error||'')?result.error:'slack_rejected',delivery.id).run();
          continue;
        }
        if(!/^\d+\.\d+$/.test(result.ts||'') || result.channel!==session.channel_id) throw new Error('send_unconfirmed');
        await this.db.batch([
          sql(this.db,"UPDATE deliveries SET state='sent',slack_ts=?,error=NULL,updated_at=? WHERE id=?",result.ts,this.now(),delivery.id),
          ...(delivery.kind==='root'?[sql(this.db,'UPDATE sessions SET root_ts=? WHERE id=?',result.ts,session.id)]:[]),
        ]);
        if(delivery.kind!=='root')await this.navigation.wake(session.id).catch(()=>{});
      } catch { await sql(this.db,"UPDATE deliveries SET state='uncertain',error='send_unconfirmed',updated_at=? WHERE id=?",this.now(),delivery.id).run(); }
    }
    // External events have their own outbox and never delay Codex reports.
    await this.events.flush(limit).catch(()=>{});
    // Optional transient display failures must never block durable reports.
    await this.activities.flush(limit).catch(()=>{});
    await this.questions.prepare().catch(()=>{});
    await this.questions.updateCards(limit).catch(()=>{});
    await this.navigation.flush(limit).catch(()=>{});
    await this.reactions.shortcuts(limit).catch(()=>{});
  }
}
