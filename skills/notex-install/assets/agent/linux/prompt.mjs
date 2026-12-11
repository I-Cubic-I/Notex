export function readSecret(label,{input=process.stdin,output=process.stderr}={}) {
  if(!input.isTTY||!output.isTTY||typeof input.setRawMode!=='function')throw new Error('Enter credentials yourself in an interactive SSH terminal. Do not use chat, arguments or redirected input.');
  return new Promise((resolve,reject)=>{
    let value='',done=false;const previousRaw=input.isRaw;
    const finish=(error)=>{
      if(done)return;done=true;input.off('data',data);input.off('end',cancel);input.off('error',cancel);
      for(const signal of ['SIGTERM','SIGHUP'])process.off(signal,cancel);
      input.setRawMode(previousRaw);input.pause();output.write('\n');
      if(error){value='';reject(error);}else{resolve(value);value='';}
    };
    const cancel=()=>finish(new Error('Credential input cancelled.'));
    const data=chunk=>{
      for(const byte of chunk) {
        if(byte===3||byte===4||byte===27){cancel();return;}
        if(byte===10||byte===13){finish();return;}
        if(byte===127||byte===8){value=value.slice(0,-1);continue;}
        if(byte===21){value='';continue;}
        if(byte<32||byte>126||value.length>=16384){finish(new Error('Invalid credential input.'));return;}
        value+=String.fromCharCode(byte);
      }
    };
    output.write(label+': ');input.setRawMode(true);input.on('data',data);input.once('end',cancel);input.once('error',cancel);
    for(const signal of ['SIGTERM','SIGHUP'])process.once(signal,cancel);
    input.resume();
  });
}
