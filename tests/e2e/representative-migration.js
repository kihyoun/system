'use strict';
const {createHash}=require('node:crypto');
const recovery=require('./recovery');

const objects=4, objectBytes=576*1024**2, totalBytes=objects*objectBytes;
const requiredFreeBytes=16*1024**3;
const maxKiBps=64*1024, interruptedKiBps=8*1024, interruptionMilliseconds=3000;
const boundedTransferMilliseconds=15*60*1000, requestMilliseconds=180000;
const format='system-candidate-migration-data-v1';

function owned(candidate){
  if(candidate.spec.representativeMigration!==true||candidate.spec.gitlabUpgradeAcceptance!==true||
    candidate.spec.fullAcceptance!==true||!/^\/recovered-data\/platform$/.test(candidate.spec.restore?.base||'')||
    !/^[a-f0-9]{24}$/.test(candidate.id||''))throw Error('representative-migration-owned-restored-platform-required');
}

async function admission(input){
  const fs=require('node:fs');
  const filesystems=['/srv/gitlab/data','/state'];
  const bytes=filesystems.map(directory=>{
    if(fs.realpathSync(directory)!==directory||!fs.lstatSync(directory).isDirectory())throw Error();
    const stat=fs.statfsSync(directory,{bigint:true});
    return stat.bavail*stat.bsize;
  });
  process.stdout.write(JSON.stringify({admitted:bytes.every(value=>value>=BigInt(input.required))}));
}

// This adapter runs without volumes, in the exact owned GitLab network namespace.
// The Admin token is passed only in stdin and the result is a size and a hash.
async function packageTransfer(input,emit=value=>process.stdout.write(JSON.stringify(value))){
  const http=require('node:http');
  const {createCipheriv,createHash}=require('node:crypto');
  const {Readable}=require('node:stream');
  const {pipeline}=require('node:stream/promises');
  const upload=input.method==='PUT', hash=createHash('sha256');
  const signal=AbortSignal.timeout(input.milliseconds);
  let bytes=0;
  const headers={Host:'gitlab.candidate.test','PRIVATE-TOKEN':input.token,'Accept-Encoding':'identity'};
  if(upload)Object.assign(headers,{'Content-Length':input.bytes,'Content-Type':'application/octet-stream'});
  const request=http.request({
    hostname:input.address,port:input.port,method:input.method,path:input.route,headers,
    signal,agent:false,maxHeaderSize:16*1024
  });
  const result=new Promise((resolve,reject)=>{
    request.once('error',reject);
    request.once('response',async response=>{
      try {
        if(response.statusCode!==(upload?201:200))throw Error();
        let responseBytes=0;
        for await(const chunk of response){
          responseBytes+=chunk.length;
          if(responseBytes>(upload?16384:input.bytes))throw Error();
          if(!upload)hash.update(chunk);
        }
        if(!upload)bytes=responseBytes;
        resolve();
      }catch(error){
        request.destroy();
        reject(error);
      }
    });
  });
  if(upload){
    const key=createHash('sha256').update(input.route).digest();
    const cipher=createCipheriv('aes-256-ctr',key,Buffer.alloc(16)), zeros=Buffer.alloc(1024*1024);
    const chunks=Readable.from((function* (){
      while(bytes<input.bytes){
        const size=Math.min(input.bytes-bytes,zeros.length);
        const chunk=cipher.update(zeros.subarray(0,size));
        hash.update(chunk);bytes+=chunk.length;
        yield chunk;
      }
    })(),{highWaterMark:1024*1024,objectMode:false});
    await Promise.all([pipeline(chunks,request,{signal}),result]);
  }else{
    request.end();
    await result;
  }
  if(bytes!==input.bytes)throw Error();
  const proof={bytes,sha256:hash.digest('hex')};
  emit(proof);
  return proof;
}

function validateObservations(rows){
  if(!Array.isArray(rows)||rows.length!==objects||
    rows.some(row=>!row||row.bytes!==objectBytes||!/^[a-f0-9]{64}$/.test(row.sha256||''))||
    new Set(rows.map(row=>row.sha256)).size!==objects)throw Error('representative-migration-package-identity-invalid');
  return rows.map(({bytes,sha256})=>({bytes,sha256}));
}

async function data(candidate,expected,method,ports={}){
  owned(candidate);
  if(!Number.isSafeInteger(expected?.projectId)||expected.projectId<1||
    !['PUT','GET'].includes(method))throw Error('representative-migration-package-request-invalid');
  const [id,name,image,running]=(await candidate.inner(['inspect','--type','container','--format',
    '{{.Id}} {{.Name}} {{.Image}} {{.State.Running}}','system_gitlab_1'],
    {timeout:10000,boundedTransport:true})).trim().split(' ');
  const adapter=candidate.spec.images.candidate?.id;
  if(!/^[a-f0-9]{64}$/.test(id||'')||name!=='/system_gitlab_1'||running!=='true'||
    !/^sha256:[a-f0-9]{64}$/.test(image||'')||!/^sha256:[a-f0-9]{64}$/.test(adapter||'')||
    ![candidate.spec.images.gitlab.id,candidate.spec.supportImages.previousGitlab.id].includes(image))
    throw Error('representative-migration-private-service-required');
  const auth=await (ports.rootToken||recovery.rootToken)(candidate);
  try{
    const rows=[];
    for(let index=0;index<objects;index++){
      const route='/api/v4/projects/'+expected.projectId+'/packages/generic/system-migration-'+candidate.id+'/1.0.0/fixture-'+index+'.bin';
      const script="let text='';process.stdin.on('data',chunk=>text+=chunk);"+
        "process.stdin.on('end',async()=>{try{await ("+packageTransfer.toString()+")(JSON.parse(text));}catch{process.exitCode=1;}});";
      const raw=await candidate.inner(['run','--rm','-i','--pull','never','--read-only','--cap-drop','ALL',
        '--security-opt','no-new-privileges','--memory','96m','--cpus','0.5','--pids-limit','24',
        '--user','65534:65534','--network','container:'+id,'--entrypoint','node',adapter,'-e',script],
        {input:JSON.stringify({address:'127.0.0.1',port:80,route,token:auth.token,method,bytes:objectBytes,milliseconds:requestMilliseconds}),
          timeout:requestMilliseconds+10000,boundedTransport:true}).catch(error=>{
          if(['candidate-overall-timeout','canceled-or-overall-timeout'].includes(error.message))throw error;
          throw Error('representative-migration-package-transfer-failed');
        });
      rows.push(JSON.parse(raw));
    }
    return validateObservations(rows);
  }finally{
    await (ports.revoke||recovery.revoke)(candidate,auth.token);
  }
}

async function prepare(candidate,expected,ports={}){
  owned(candidate);
  const node=ports.node||recovery.node;
  const capacity=JSON.parse(await node(candidate,admission,{required:requiredFreeBytes},{timeout:10000,boundedTransport:true}).catch(error=>{
    if(['candidate-overall-timeout','canceled-or-overall-timeout'].includes(error.message))throw error;
    throw Error('representative-migration-capacity-unverified');
  }));
  if(capacity.admitted!==true)throw Error('representative-migration-capacity-below-floor');
  return data(candidate,expected,'PUT',ports);
}

async function verify(candidate,expected,original,ports={}){
  if(JSON.stringify(await data(candidate,expected,'GET',ports))!==JSON.stringify(validateObservations(original)))
    throw Error('representative-migration-package-bytes-changed');
}

function proof(original,transfer,interruption){
  return {
    format,objects,bytes:totalBytes,
    sha256:createHash('sha256').update(JSON.stringify(validateObservations(original))).digest('hex'),
    transfer,interruption,baselineVerified:true,migratedVerified:true,rollbackVerified:true
  };
}

function sanitize(value){
  const transfer=value?.transfer, interruption=value?.interruption;
  if(value?.format!==format||value.objects!==objects||value.bytes!==totalBytes||
    !/^[a-f0-9]{64}$/.test(value.sha256||'')||
    ['baselineVerified','migratedVerified','rollbackVerified'].some(key=>value[key]!==true)||
    transfer?.maxKiBps!==maxKiBps||!Number.isSafeInteger(transfer.bytes)||transfer.bytes<totalBytes||
    !Number.isSafeInteger(transfer.milliseconds)||transfer.milliseconds<Math.floor(transfer.bytes/(maxKiBps*1024)*900)||
    transfer.milliseconds>boundedTransferMilliseconds||
    interruption?.maxKiBps!==interruptedKiBps||interruption.milliseconds!==interruptionMilliseconds||
    !Number.isSafeInteger(interruption.elapsedMilliseconds)||interruption.elapsedMilliseconds<interruptionMilliseconds-250||
    interruption.elapsedMilliseconds>30000||
    ['nativeTimeout','checkpointUnpublished','leasesRetained','previousGenerationResumed','dataVerified']
      .some(key=>interruption[key]!==true))return undefined;
  return {format,objects,bytes:totalBytes,sha256:value.sha256,
    transfer:{maxKiBps,bytes:transfer.bytes,milliseconds:transfer.milliseconds},
    interruption:{maxKiBps:interruptedKiBps,milliseconds:interruptionMilliseconds,elapsedMilliseconds:interruption.elapsedMilliseconds,nativeTimeout:true,
      checkpointUnpublished:true,leasesRetained:true,previousGenerationResumed:true,dataVerified:true},
    baselineVerified:true,migratedVerified:true,rollbackVerified:true};
}

// Reuse the real session and watchdog for every command. Only the exact cold
// data copy to the candidate checkpoint receives these fixture-only controls.
function instrumentCheckpoint(engine,limits,interrupted){
  let transfer,elapsedMilliseconds;
  engine.run=(binary,args,options={})=>{
    if(binary!=='rsync'||args.at(-2)!==engine.serviceData+'/data/'||
      args.at(-1)!==engine.checkpoints+'/gitlab/data/')return engine.ownedRun(binary,args,options);
    if(options.timeout!==null)throw Error('representative-migration-checkpoint-policy-changed');
    const maxKiBps=interrupted?limits.interruptedKiBps:limits.maxKiBps;
    const started=performance.now();
    try{
      const output=engine.ownedRun(binary,['--bwlimit='+maxKiBps,'--stats',...(interrupted?['--partial']:[]),...args],{
        ...options,env:{PATH:process.env.PATH,LC_ALL:'C'},timeout:interrupted?limits.interruptionMilliseconds:limits.boundedTransferMilliseconds
      });
      const bytes=Number(/^Total transferred file size: ([0-9,]+) bytes$/m.exec(output)?.[1].replaceAll(',',''));
      transfer={maxKiBps,bytes,milliseconds:Math.floor(performance.now()-started)};
      return output;
    }finally{
      elapsedMilliseconds=Math.floor(performance.now()-started);
    }
  };
  return {transfer:()=>transfer,elapsed:()=>elapsedMilliseconds};
}

module.exports={owned,prepare,verify,proof,sanitize,packageTransfer,validateObservations,totalBytes,objects,objectBytes,
  requiredFreeBytes,maxKiBps,interruptedKiBps,interruptionMilliseconds,boundedTransferMilliseconds,instrumentCheckpoint};
