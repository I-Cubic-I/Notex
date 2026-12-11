import {validDiagnostic} from './diagnostic-protocol.mjs';
export async function recordDiagnostic(db,device,data,now){
 if(!validDiagnostic(data))return false;
 await db.prepare(`INSERT INTO device_diagnostics(device_id,sequence,report_json,checked_at)
 SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM devices WHERE id=? AND revoked=0)
 ON CONFLICT(device_id) DO UPDATE SET sequence=excluded.sequence,report_json=excluded.report_json,checked_at=excluded.checked_at
 WHERE device_diagnostics.sequence<excluded.sequence`).bind(device.id,data.sequence,JSON.stringify(data),now,device.id).run();
 return true;
}
