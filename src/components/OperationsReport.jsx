import {saleActivityLabels} from '../domain/commerce.mjs';
import {latestCompleteComparison} from '../domain/reportHistory.mjs';
import {unitCostText} from '../utils/purchaseUtils.js';
import {purchaseInventoryStates} from '../domain/purchaseInventory.mjs';
import {useEffect,useState} from 'react';
import ContentPanel from './ContentPanel';
import DataTable from './DataTable';
import Feedback from './Feedback';
import {money} from '../utils/salesUtils.js';
const moneyOrUnknown=n=>n==null?'Sin datos':money(n);
function downloadHistory(rows) {
 const status={complete:'Mes completo',partial:'Parcial',unavailable:'Sin cobertura'};
 const lines=['Mes,Compras MXN,Cobertura compras,Ventas MXN,Cobertura ventas',
  ...rows.map(({month,purchases,sales})=>[month,purchases.amount??'',status[purchases.status],sales.amount??'',status[sales.status]].join(','))];
 const url=URL.createObjectURL(new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
 const link=document.createElement('a');
 link.href=url;
 link.download='Nexo-Historial-mensual.csv';
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),60000);
}
const monthlyCell=cell=>cell.status==='unavailable'?'Sin cobertura':`${money(cell.amount)}${cell.status==='partial'?' · Parcial':''}`;
const range=coverage=>coverage.first?`${coverage.first} a ${coverage.last}`:'Sin registros';
const value=n=>n==null?'Sin determinar':Number(n).toLocaleString('es-MX',{maximumFractionDigits:4});
export default function OperationsReport({activity}){
 const [from,setFrom]=useState(''),[to,setTo]=useState(''),[captured,setReport]=useState(null),[error,setError]=useState(''),[section,setSection]=useState(activity==='GENERAL'?'overview':'rotation');
 const requestKey=JSON.stringify([activity,from,to]),report=captured?.key===requestKey?captured.value:null;
 const invalid=Boolean(from&&to&&from>to);
 useEffect(()=>{
  const controller=new AbortController();let active=true;
  if(!invalid)fetch('/api/v1/reports/operations?'+new URLSearchParams({activity,from,to}),{signal:controller.signal,cache:'no-store'}).then(async r=>{if(!r.ok)throw Error('No se pudo consultar el análisis comercial.');return r.json();}).then(r=>{if(active){setReport({key:requestKey,value:r});setError('');}}).catch(e=>{if(active&&e.name!=='AbortError')setError(e.message);});
  return()=>{active=false;controller.abort();};
 },[activity,from,to,invalid,requestKey]);
 return <ContentPanel title={activity==='GENERAL'?'Resultados del negocio':'Resultados por actividad'}><div className="filter-bar"><label>Desde<input className="form-control" type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>Hasta<input className="form-control" type="date" value={to} onChange={e=>setTo(e.target.value)}/></label><label>Análisis<select className="form-select" value={section} onChange={e=>setSection(e.target.value)}>{activity==='GENERAL'&&<><option value="overview">Ventas por actividad</option><option value="payments">Cobros y redondeo</option></>}<option value="pending">Compras e insumos pendientes</option><option value="margin">Ventas y cobertura de costos</option><option value="rotation">Mayor y menor salida por producto</option><option value="trends">Historial mensual</option><option value="yield">Rendimiento real de preparaciones</option><option value="suppliers">Costos reales por proveedor</option></select></label></div>
 <Feedback message={invalid?'Desde debe ser anterior o igual a Hasta.':error}/>{!report&&!invalid&&!error&&<p role="status">Consultando el análisis…</p>}
 {report&&!invalid&&<>
 <p className="form-text">Ventas registradas del {range(report.coverage.sales)}. Compras registradas del {range(report.coverage.purchases)}. Las fechas indican el primer y último registro disponible. El filtro consulta operaciones en ese intervalo. Las compras e insumos pendientes muestran la situación actual.</p>
 {section==='overview'&&(report.commercial?<><div className="report-actions">
 <p><strong>Cobro final vigente</strong> · {moneyOrUnknown(report.payments.collected)}</p>
 <p><strong>Valor comercial sin recargas</strong> · {moneyOrUnknown(report.payments.commercial)}</p>
 <p><strong>Recargas</strong> · {moneyOrUnknown(report.payments.recharge)}</p>
 </div><DataTable mobileCards data={Object.entries(saleActivityLabels).filter(([key])=>key!=='SIN_CLASIFICAR'||report.commercial.byActivity[key]!==0).map(([key,name])=>{
 const coverage=report.activityCoverage[key];
 const window=report.activityWindows[key];
 return {name,amount:window.days?report.commercial.byActivity[key]:null,first:coverage.first??'Sin registros'};
 })} columns={[{accessorKey:'name',header:'Actividad'},{accessorKey:'first',header:'Primer registro'},{id:'amount',header:'Importe registrado',accessorFn:r=>moneyOrUnknown(r.amount)}]}/>
 <p className="form-text">Los importes por actividad se obtienen de los renglones registrados. Los ajustes y redondeos del ticket se consultan en Cobros y redondeo.</p></>:<p>El período seleccionado queda fuera del historial de ventas registrado.</p>)}
 {report.businessUnclassifiedRevenue>0&&<p className="alert alert-info">Ingresos históricos sin actividad asignada en el negocio: {money(report.businessUnclassifiedRevenue)}. Se incluyen en el resumen general como ventas sin clasificar.</p>}
 {section==='payments'&&(report.payments?<><p>Valor comercial: {moneyOrUnknown(report.salesWindow.days?report.payments.commercial:null)}. Recargas telefónicas: {moneyOrUnknown(report.salesWindow.days?report.payments.recharge:null)}. Redondeos: {moneyOrUnknown(report.salesWindow.days?report.payments.rounding:null)}. Cobro final vigente: {!report.salesWindow.days||report.payments.collected==null?'Sin determinar':money(report.payments.collected)}. Último cobro confirmado: {!report.salesWindow.days||report.payments.confirmedCollected==null?'Sin determinar':money(report.payments.confirmedCollected)}. Cobros asociados a anulaciones: {!report.salesWindow.days||report.payments.voidedCharge==null?'Sin determinar':money(report.payments.voidedCharge)} (no implica devolución monetaria registrada).</p><DataTable mobileCards data={report.payments.rows} columns={[{accessorKey:'date',header:'Fecha'},{accessorKey:'folio',header:'Venta'},{accessorKey:'payment',header:'Pago'},{id:'commercial',header:'Valor comercial',accessorFn:r=>money(r.commercial)},{id:'recharge',header:'Recargas telefónicas',accessorFn:r=>money(r.recharge)},{id:'rounding',header:'Redondeo',accessorFn:r=>money(r.rounding)},{id:'document',header:'Total documentado',accessorFn:r=>r.documentTotal==null?'Sin determinar':money(r.documentTotal)},{id:'confirmed',header:'Último cobro confirmado',accessorFn:r=>r.confirmedCollected==null?'Sin determinar':money(r.confirmedCollected)},{id:'collected',header:'Cobro final',accessorFn:r=>r.collected==null?'Sin determinar':money(r.collected)},{accessorKey:'policy',header:'Política'},{id:'state',header:'Estado',accessorFn:r=>r.voided?'Anulada; liquidación no registrada':r.settlement?'Revisada; diferencia sin liquidación registrada':'Vigente'}]}/></>:<p>Selecciona Resumen general del negocio para consultar cobros y redondeos. No se reparten ajustes de tickets mixtos entre productos o actividades.</p>)}
 {section==='pending'&&<><p>Las compras históricas requieren conciliación, incluso cuando exista un ajuste manual parecido. Los insumos pendientes no son producto elaborado.</p><DataTable mobileCards data={report.pendingPurchases} columns={[{accessorKey:'date',header:'Fecha'},{accessorKey:'purchaseId',header:'Compra'},{accessorKey:'name',header:'Artículo'},{accessorKey:'productName',header:'Producto final'},{id:'state',header:'Situación',accessorFn:r=>r.state==='prepare'?'Pendiente de elaboración':'Pendiente de conciliación'},{id:'historic',header:'Origen',accessorFn:r=>r.historical?'Compra histórica':'Compra posterior al corte'}]}/></>}
 {section==='margin'&&<><p>La utilidad bruta en pesos y el margen porcentual requieren el costo de las unidades vendidas. Las compras y elaboraciones aportan referencias por separado.</p>
 <button type="button" className="btn btn-outline-secondary mb-3" onClick={()=>setSection('suppliers')}>Consultar referencias de costo</button>
 <DataTable mobileCards data={report.margins} columns={[{accessorKey:'date',header:'Fecha'},{accessorKey:'folio',header:'Venta'},{accessorKey:'name',header:'Producto'},{id:'revenue',header:'Importe de venta',accessorFn:r=>money(r.revenue)},{accessorKey:'referenceCount',header:'Referencias anteriores'},{accessorKey:'reason',header:'Cobertura'}]}/></>}
 {section==='rotation'&&<><p>Salidas por ventas dentro de cada unidad. Ordena de mayor a menor o de menor a mayor para comparar productos de la misma unidad. Período observado: {report.observationDays??'sin determinar'} días. No representa una razón contable de rotación ni combina litros con piezas.</p><DataTable mobileCards data={report.rotation} columns={[{accessorKey:'name',header:'Producto'},{accessorKey:'unit',header:'Unidad'},{id:'quantity',header:'Salida por ventas',accessorFn:r=>r.quantity,Cell:({row})=>value(row.original.quantity)},{id:'daily',header:'Salida diaria orientativa',accessorFn:r=>r.perDay,Cell:({row})=>value(row.original.perDay)},{accessorKey:'reason',header:'Cobertura'}]} initialSorting={[{id:'unit',desc:false},{id:'quantity',desc:true}]}/><p className="form-text">Las salidas son brutas antes de devoluciones; las ventas anuladas se excluyen. Un desglose pendiente impide afirmar que el producto tuvo cero ventas.</p></>}
 {section==='trends'&&<>{report.monthly.length>0&&<button type="button" className="btn btn-outline-secondary mb-3" onClick={()=>downloadHistory(report.monthly)}>Exportar historial CSV</button>}
 {[['sales','Ventas'],['purchases','Compras']].map(([key,label])=>{
 const comparison=latestCompleteComparison(report.monthly,key);
 return comparison&&<p key={key}><strong>{label}</strong> · {comparison.current} frente a {comparison.previous} · {comparison.difference>0?'+':''}{money(comparison.difference)}</p>;
 })}
 <DataTable mobileCards data={report.monthly} columns={[{accessorKey:'month',header:'Mes'},{id:'purchases',header:'Compras registradas',accessorFn:r=>monthlyCell(r.purchases)},{id:'sales',header:'Ventas registradas',accessorFn:r=>monthlyCell(r.sales)}]}/><p className="form-text">Cada importe corresponde a registros vigentes. Un mes parcial puede empezar después del día 1 o incluir un corte antes del fin de mes. Los ceros indican que no hay operaciones vigentes registradas en el tramo observado. Las comparaciones usan los dos últimos meses calendario completos del filtro.</p></>}
 {section==='yield'&&<DataTable mobileCards data={report.preparations} columns={[{accessorKey:'purchaseDate',header:'Fecha de compra'},{accessorKey:'preparedDate',header:'Elaboración registrada'},{accessorKey:'purchaseId',header:'Compra'},{accessorKey:'name',header:'Insumo'},{accessorKey:'productName',header:'Producto obtenido'},{id:'input',header:'Cantidad comprada',accessorFn:r=>`${value(r.inputQuantity)} ${r.inputUnit}`},{id:'consumed',header:'Base consumida (L)',accessorFn:r=>value(r.consumedLiters)},{id:'expected',header:'Rendimiento orientativo',accessorFn:r=>`${value(r.expected)} ${r.unit||''}`},{id:'actual',header:'Cantidad real confirmada',accessorFn:r=>`${value(r.actual)} ${r.unit||''}`},{id:'yield',header:'Rendimiento real por unidad de insumo',accessorFn:r=>value(r.realYield)},{id:'rate',header:'Real / orientativo %',accessorFn:r=>value(r.achievement)},{id:'state',header:'Estado',accessorFn:r=>purchaseInventoryStates[r.state]||'Consultar historial'},{id:'voided',header:'Compra vigente',accessorFn:r=>r.voided?'Anulada; consultar destino físico':'Sí'}]}/>}
 {section==='suppliers'&&<><DataTable mobileCards data={report.supplierCosts} columns={[{accessorKey:'name',header:'Producto'},{accessorKey:'supplierName',header:'Proveedor'},{id:'nature',header:'Abastecimiento',accessorFn:r=>r.nature==='input'?'Elaboración':'Producto terminado'},{accessorKey:'date',header:'Fecha de compra'},{accessorKey:'unit',header:'Unidad comparable'},{id:'cost',header:'Costo real por unidad',accessorFn:r=>r.cost,Cell:({row})=>unitCostText(row.original.cost)},{accessorKey:'purchaseId',header:'Compra verificable'}]} initialSorting={[{id:'name',desc:false},{id:'cost',desc:false}]}/><p className="form-text">Solo cantidades físicas confirmadas y costos realmente pagados. Un concentrado sin elaboración confirmada no se compara como litros ya obtenidos. Son referencias históricas, no cotizaciones vigentes garantizadas. Los niveles de mayoreo se consultan por proveedor en Compras.</p></>}
 <details className="mt-3"><summary>Alcance de los cálculos</summary><ul>{report.limitations.map(text=><li key={text}>{text}</li>)}</ul></details>
 </>}
 </ContentPanel>;
}
