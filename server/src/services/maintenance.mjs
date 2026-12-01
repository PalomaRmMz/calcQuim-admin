import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';

const reads=new Set(['GET','HEAD','OPTIONS']);
const guardedMethods=new Set(['command','cancelMobileAttempt','webSaleStatus']);
export const maintenanceMessage='Actualización en preparación. Conserva tu captura. El servidor todavía no admite nuevas escrituras.';

export function createMaintenance({initiallyClosed=false,now=Date.now,heartbeatTimeoutMs=30000}={}) {
  const context=new AsyncLocalStorage();
  const sessions=new Map();
  const retired=new Map();
  let epoch=initiallyClosed?randomUUID():null;
  let sealed=false;
  let requests=0,operations=0;
  const status=()=>({closed:epoch!==null,epoch,sealed,requests,operations,
    sessions:sessions.size,unresolved:[...sessions.values()].filter(value=>value.acknowledgedEpoch!==epoch||epoch===null).length});
  // Sleep and a network failure are indistinguishable from a closed tab.
  const inspect=()=>[...sessions.entries()].map(([id,entry])=>({
    id,...entry,
    connection:now()-entry.lastHeartbeatAt>heartbeatTimeoutMs?'heartbeat_vencido':'heartbeat_reciente',
  }));
  const reject=res=>res.status(503).set('Cache-Control','no-store').json({
    error:{code:'MAINTENANCE_WRITE_CLOSED',message:maintenanceMessage},
  });

  function ingress(req,res,next) {
    if(reads.has(req.method))return next();
    if(epoch!==null)return reject(res);
    const ticket={open:true};
    requests++;
    const release=()=>{
      if(!ticket.open)return;
      ticket.open=false;
      requests--;
    };
    res.once('finish',release);
    res.once('close',release);
    return context.run(ticket,next);
  }

  function protect(service,ApiError) {
    return new Proxy(service,{
      get(target,name,receiver) {
        const method=Reflect.get(target,name,receiver);
        if(!guardedMethods.has(name)||typeof method!=='function')return method;
        return async (...args)=>{
          if(name==='webSaleStatus'&&args[2]!==true)return method.apply(target,args);
          if(epoch!==null&&!context.getStore()?.open)
            throw new ApiError(503,'MAINTENANCE_WRITE_CLOSED',maintenanceMessage);
          operations++;
          try{return await method.apply(target,args);}
          finally{operations--;}
        };
      },
    });
  }

  function session(req,res) {
    const {id,acknowledge,release,pending}=req.body??{};
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))return res.sendStatus(400);
    if(pending!==undefined&&typeof pending!=='boolean'||release!==undefined&&release!==true)return res.sendStatus(400);
    const at=now();
    for(const [key,until] of retired){
      if(until>at)break;
      retired.delete(key);
    }
    if(retired.has(id))return release===true?res.set('Cache-Control','no-store').json(status()):res.sendStatus(410);
    const existing=sessions.get(id);
    if(!existing&&(sealed||sessions.size+retired.size>=10000))return res.sendStatus(503);
    if(acknowledge!==undefined&&(!epoch||acknowledge!==epoch||pending===true))return res.sendStatus(409);
    if(release===true&&(!existing||pending!==false||epoch!==null&&acknowledge!==epoch))return res.sendStatus(409);
    if(release===true){
      sessions.delete(id);
      retired.set(id,at+heartbeatTimeoutMs*2);
    }
    else sessions.set(id,{
      client:'Web',createdAt:existing?.createdAt??at,lastHeartbeatAt:at,
      pending:pending??existing?.pending??null,
      acknowledgedEpoch:pending===true?null:acknowledge??existing?.acknowledgedEpoch??null,
    });
    return res.set('Cache-Control','no-store').json(status());
  }

  function assertDrained(coverage) {
    if(!epoch||requests||operations||status().unresolved||
      coverage?.epoch!==epoch||coverage.webLegacyResolved!==true||coverage.mobileQueuesResolved!==true)
      throw Error('La ventana de mantenimiento no tiene evidencia completa de drenaje.');
    return status();
  }
  return {status,inspect,ingress,protect,session,assertDrained,
    begin(){epoch??=randomUUID();return status();},
    reopen(){epoch=null;sealed=false;return status();},
    seal(coverage){assertDrained(coverage);sealed=true;return status();},
  };
}
