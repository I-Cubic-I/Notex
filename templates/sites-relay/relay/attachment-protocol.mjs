export const MAX_FILE=20*1024*1024,MAX_FILES=10;
export function uploadURL(value){
 if(typeof value!=='string'||value.length>4096||/[\s\\]/.test(value))return false;
 try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='files.slack.com'&&!u.username&&!u.password&&!u.port&&!u.hash&&u.pathname.startsWith('/upload/');}catch{return false;}
}
export function validFile(f){return f&&Number.isInteger(f.index)&&f.index>=0&&f.index<MAX_FILES&&typeof f.name==='string'&&f.name.length>0&&f.name.length<=255&&!/[\x00-\x1f\x7f\\/]/.test(f.name)&&!['.','..'].includes(f.name)&&Number.isSafeInteger(f.size)&&f.size>0&&f.size<=MAX_FILE&&/^[a-f0-9]{64}$/.test(f.digest??'');}
