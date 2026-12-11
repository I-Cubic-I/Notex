// Public diagnostic fields only. Never transport exception text, paths or tokens.
export const DIAGNOSTIC_CODES=Object.freeze(['ok','extension_unverified','transport_removed','bridge_reload_required','bridge_not_running','extension_not_found','extension_ambiguous','extension_mismatch','connection_unavailable','diagnostic_timeout','legacy_features_limited','protocol_changed','diagnostic_failed']);
export const DIAGNOSTIC_IDLE_MS=7*24*60*60*1000;
export const validVersion=v=>typeof v==='string'&&/^\d{1,6}(?:\.\d{1,6}){1,4}$/.test(v);
export function validDiagnostic(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const keys=['version','sequence','code','transport','extensionVersion','runningVersions','agentVersion'];
 return Object.keys(value).length===keys.length&&Object.keys(value).every(k=>keys.includes(k))&&value.version===1&&Number.isSafeInteger(value.sequence)&&value.sequence>0&&DIAGNOSTIC_CODES.includes(value.code)&&['bridge','legacy','unknown'].includes(value.transport)&&(value.extensionVersion===null||validVersion(value.extensionVersion))&&Array.isArray(value.runningVersions)&&value.runningVersions.length<=8&&value.runningVersions.every(validVersion)&&new Set(value.runningVersions).size===value.runningVersions.length&&value.agentVersion==='diagnostics-1';
}
