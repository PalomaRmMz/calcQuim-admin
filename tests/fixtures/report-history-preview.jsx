import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import 'bootstrap/dist/css/bootstrap.min.css';
import OperationsReport from '../../src/components/OperationsReport.jsx';
import {operationsReport} from '../../src/domain/operationsReport.mjs';
import '../../src/styles/components/Reports.css';

const products=[
 {id:1,name:'Detergente líquido',active:true,activity:'LIMPIEZA',unit:'litro'},
 {id:2,name:'Escoba',active:true,activity:'JARCERIA',unit:'pieza'},
];
const dates=Array.from({length:90},(_,i)=>new Date(Date.UTC(2026,7,30+i)).toISOString().slice(0,10));
const sales=dates.flatMap((date,i)=>{
 if(i%7===0)return [];
 const items=[{productId:1,activity:'LIMPIEZA',lineType:'physical',name:'Detergente líquido',unit:'litro',quantity:2,amount:40}];
 if(i%4===0)items.push({productId:2,activity:'JARCERIA',lineType:'physical',name:'Escoba',unit:'pieza',quantity:1,amount:65});
 if(i%6===0)items.push({activity:'LAVANDERIA',lineType:'service',name:'Lavado',unit:'servicio',quantity:1,amount:75});
 if(i%8===0)items.push({activity:'RECARGAS',lineType:'phoneRecharge',name:'Recarga',unit:'servicio',quantity:1,amount:50});
 return [{id:String(i),folio:String(i+1),date,payment:i%19===0?'Transferencia':'Efectivo',total:items.reduce((sum,item)=>sum+item.amount,0),items,voidedAt:i===23?date:null}];
});
const purchases=dates.filter((_,i)=>i%15===0).map((date,i)=>({id:String(i),date:i===0?'2026-07-30':date,activity:i%3?'LIMPIEZA':'JARCERIA',total:300,items:[]}));
const movements=sales.flatMap(s=>s.voidedAt?[]:s.items.flatMap((item,ordinal)=>item.productId?[{id:s.id+'-'+ordinal,kind:'sale',sale_id:s.id,sale_ordinal:ordinal,product_id:String(item.productId),quantity:-item.quantity}]:[]));
const model={data:{products,sales,categories:[],productLines:[],procurement:{purchases}},inventory:{products:[],movements,pending:[]}};
globalThis.fetch=async url=>{
 const path=new URL(url,location.origin);
 if(path.pathname!=='/api/v1/reports/operations')return new Response(null,{status:404});
 return Response.json(operationsReport(model,{...Object.fromEntries(path.searchParams),today:dates.at(-1)}));
};
export function Preview(){
 const [activity,setActivity]=useState('GENERAL');
 return <main className="container py-4"><h1 className="h3">Nexo · Reportes</h1>
 <p>Ensayo aislado · {dates.length} días · {sales.length} tickets · {purchases.length} compras · {movements.length} salidas de inventario</p>
 <label className="mb-3">Actividad del reporte<select className="form-select" value={activity} onChange={e=>setActivity(e.target.value)}><option value="GENERAL">Resumen general del negocio</option><option value="LIMPIEZA">Productos de limpieza</option><option value="JARCERIA">Jarcería</option></select></label>
 <OperationsReport key={activity} activity={activity}/></main>;
}
createRoot(document.getElementById('root')).render(<Preview/>);

