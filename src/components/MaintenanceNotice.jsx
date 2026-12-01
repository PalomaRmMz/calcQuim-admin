import {useCallback,useEffect,useRef,useState} from 'react';

const placement={position:'fixed',bottom:'1rem',right:'1rem',zIndex:1200,maxWidth:'min(32rem, calc(100vw - 2rem))'};
const sessionKey='nexo:maintenance-session';

export default function MaintenanceNotice({operational,openAttempt,onFreeze}) {
    const [id,setId]=useState(null);
    const [status,setStatus]=useState(null),[error,setError]=useState('');
    const sequence=useRef(0),confirming=useRef(false);
    const [finished,setFinished]=useState(false);
    const mode=operational?'operational':'synthetic';
    useEffect(()=>{
        let active=true;
        let unlocked;
        const lease=new Promise(resolve=>{unlocked=resolve;});
        function assignFreshId() { if(active)setId(crypto.randomUUID()); }
        async function acquire() {
            if(!navigator.locks){assignFreshId();return;}
            const remembered=sessionStorage.getItem(sessionKey);
            const candidate=/^[a-f0-9-]{36}$/.test(remembered??'')?remembered:crypto.randomUUID();
            async function hold(key) {
                return navigator.locks.request(sessionKey+':'+key,{ifAvailable:true},async lock=>{
                    if(!lock||!active)return false;
                    sessionStorage.setItem(sessionKey,key);
                    setId(key);
                    await lease;
                    return true;
                });
            }
            if(!await hold(candidate)&&active)await hold(crypto.randomUUID());
        }
        acquire().catch(assignFreshId);
        return ()=>{active=false;unlocked();};
    },[]);
    const hasPendingCapture=useCallback(()=>{
        try {
            return Boolean(openAttempt||localStorage.getItem('nexo:web-sale-attempt')||
                document.querySelector('[role="dialog"],[contenteditable="true"],main form'));
        } catch {
            return true;
        }
    },[openAttempt]);
    const report=useCallback(async(signal,acknowledge,release)=>{
        const response=await fetch('/api/v1/maintenance/session',{
            method:'POST',signal,headers:{'Content-Type':'application/json','X-CalcQuim-Mode':mode},
            body:JSON.stringify({id,acknowledge,release,pending:hasPendingCapture()}),
        });
        if(!response.ok)throw Error('No se pudo comprobar el estado del mantenimiento.');
        return response.json();
    },[id,mode,hasPendingCapture]);
    useEffect(()=>{
        if(finished||!id)return;
        const controller=new AbortController();
        async function update() {
            if(confirming.current)return;
            const request=++sequence.current;
            try {
                const response=await report(controller.signal);
                if(!controller.signal.aborted&&request===sequence.current){
                    setStatus(response);setError('');
                    if(!response.closed&&!confirming.current)onFreeze(false);
                }
            } catch(error) {
                if(!controller.signal.aborted&&request===sequence.current)setError(error.message);
            }
        }
        update();
        const timer=setInterval(update,3000);
        return ()=>{controller.abort();clearInterval(timer);};
    },[id,onFreeze,finished,report]);
    async function finish() {
        if(confirming.current)return;
        if(hasPendingCapture()){
            setError('Resuelve primero la venta pendiente o cierra de forma deliberada el formulario abierto.');
            return;
        }
        confirming.current=true;
        sequence.current++;
        onFreeze(true);
        setFinished(true);
        try {
            let current=status;
            try { await report(undefined,current?.epoch??undefined,true); }
            catch {
                current=await report();
                if(hasPendingCapture())throw Error('Hay una captura pendiente. Conserva esta pestaña y revisa su estado.');
                await report(undefined,current.epoch??undefined,true);
            }
            setError('');
        } catch(error){setError(error.message);}
        finally{confirming.current=false;}
    }
    if(finished)return <section className="alert alert-info mb-0" role="status" style={placement}>
        <p>{error||'Esta pestaña terminó de trabajar. Actualiza la página para iniciar otra sesión.'}</p>
        {error?<button type="button" className="btn btn-outline-dark" onClick={finish}>Reintentar cierre seguro</button>:
            <button type="button" className="btn btn-outline-dark" onClick={()=>{
                try { sessionStorage.removeItem(sessionKey); } finally { location.reload(); }
            }}>Actualizar página</button>}
    </section>;
    if(!status?.closed)return <>
        {error&&<p role="status">{error}</p>}
        {status&&<button type="button" className="btn btn-outline-secondary btn-sm" style={placement} onClick={finish}>Terminar sesión sin capturas pendientes</button>}
    </>;
    return <section className="alert alert-warning mb-0" role="status" style={placement}>
        <p>Actualización en preparación. Las consultas siguen disponibles y las escrituras nuevas están pausadas.</p>
        <button type="button" className="btn btn-outline-dark" disabled={Boolean(openAttempt)} onClick={finish}>
                Confirmar que terminé y no tengo capturas sin guardar
        </button>
        {error&&<p>{error}</p>}
    </section>;
}
