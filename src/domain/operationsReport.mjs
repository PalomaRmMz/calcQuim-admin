import {commerceReport, saleActivityLabels, saleReportLineActivity} from './commerce.mjs';
import {monthlyHistory, observedWindow, recordCoverage} from './reportHistory.mjs';
import {filterInventoryReport,inventoryReportRows,inventoryReportSummary} from '../services/inventoryReport.js';
import {isRecharge} from './phoneRecharge.mjs';
import {reportedCollection} from './reportPayment.mjs';
import {productActivity,purchaseActivity} from './activityScope.mjs';
import {inventoryConvert} from '../services/inventoryUnits.js';
import {validDate} from '../utils/procurementUtils.js';
import {localDate} from '../utils/salesUtils.js';
const n=value=>value!=null&&value!==''&&Number.isFinite(Number(value))?Number(value):null;
export function operationsReport({data,inventory,purchases},{activity='LIMPIEZA',from='',to='',today=localDate()}={}){
 if(!['LIMPIEZA','JARCERIA','GENERAL'].includes(activity)||from&&!validDate(from)||to&&!validDate(to)||from&&to&&from>to)throw Error('Actividad o período inválido.');
 const inScope=a=>activity==='GENERAL'||a===activity,inPeriod=date=>(!from||date>=from)&&date<=today&&(!to||date<=to);
 const products=data.products.filter(p=>inScope(productActivity(p))),ids=new Set(products.map(p=>String(p.id))),byId=new Map(data.products.map(p=>[String(p.id),p]));
 const rows=(purchases?.rows||[]).filter(r=>inScope(r.activity)),liveRows=rows.filter(r=>!r.voided);
 const candidates=liveRows.filter(r=>!r.removed&&['applied','included'].includes(r.state)&&n(r.actual_quantity)>0&&n(r.source.total)!=null).map(r=>({productId:String(r.product_id),unit:r.unit,cost:Number(r.source.total)/Number(r.actual_quantity),at:r.updated_at instanceof Date?r.updated_at.toISOString():r.updated_at,date:r.date,supplierId:r.supplierId,supplierName:r.supplierName,purchaseId:r.purchase_id,nature:r.nature}));
 const trend=new Map(),salesByProduct=new Map(),margins=[];
 const purchaseScope=p=>purchaseActivity(p)??(p.items.some(i=>i.sourcingType)?'LIMPIEZA':null);
 const scopedPurchases=data.procurement.purchases.filter(p=>inScope(purchaseScope(p)));
 const activityDates=Object.fromEntries(Object.keys(saleActivityLabels).map(key=>[key,[]]));
 for(const sale of data.sales){
  for(const key of new Set(sale.items.map((_,ordinal)=>saleReportLineActivity(sale,ordinal,byId))))activityDates[key].push(sale.date);
 }
 const activityCoverage=Object.fromEntries(Object.entries(activityDates).map(([key,dates])=>[key,recordCoverage(dates)]));
 const coverage={
  sales:activity==='GENERAL'?recordCoverage(data.sales.map(s=>s.date)):activityCoverage[activity],
  purchases:recordCoverage(scopedPurchases.map(p=>p.date)),
 };
 const activityWindows=Object.fromEntries(Object.entries(activityCoverage).map(([key,value])=>[key,observedWindow(value,from,to,today)]));
 const salesWindow=observedWindow(coverage.sales,from,to,today);
 const month=date=>{const key=date.slice(0,7);if(!trend.has(key))trend.set(key,{month:key,purchases:0,sales:0});return trend.get(key);};
 for(const purchase of scopedPurchases.filter(p=>!p.voidedAt&&inPeriod(p.date))){
  month(purchase.date).purchases+=Math.round(purchase.total*100);
 }
 const movements=inventory.movements||[],reversed=new Set(movements.map(m=>m.reversal_of).filter(Boolean));
 const outputsByLine=new Map(),returnedSales=new Set(),costsByProduct=new Map(),preparationByLot=new Map();
 const movementDate=m=>m.occurred_at?new Date(m.occurred_at).toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'}):null;
 const lineKey=(saleId,ordinal,productId)=>JSON.stringify([saleId,Number(ordinal),String(productId)]);
 for(const m of movements){
  if(reversed.has(m.id))continue;
  if(m.kind==='prepared'&&m.reference?.purchaseLotKey){
   const key=m.reference.purchaseLotKey,previous=preparationByLot.get(key);
   if(!previous||new Date(m.occurred_at)>new Date(previous.occurred_at))preparationByLot.set(key,m);
  }
  if(m.kind==='return')returnedSales.add(m.sale_id);
  if(m.kind==='sale'){const key=lineKey(m.sale_id,m.sale_ordinal,m.product_id);if(!outputsByLine.has(key))outputsByLine.set(key,[]);outputsByLine.get(key).push(m);}
 }
 for(const c of candidates){const key=JSON.stringify([c.productId,c.unit]);if(!costsByProduct.has(key))costsByProduct.set(key,[]);costsByProduct.get(key).push(c);}
 for(const list of costsByProduct.values())list.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
 let unattributedRevenue=0,businessUnclassifiedRevenue=0;
 for(const sale of data.sales.filter(s=>!s.voidedAt&&inPeriod(s.date))){
  for(const [ordinal,item]of sale.items.entries()){
   if(isRecharge(item))continue;
   const p=byId.get(String(item.productId)),a=saleReportLineActivity(sale,ordinal,byId);
   if(a==='SIN_CLASIFICAR'){const cents=Math.round(item.amount*100);businessUnclassifiedRevenue+=cents;if(activity==='GENERAL'){unattributedRevenue+=cents;month(sale.date).sales+=cents;}continue;}if(!inScope(a))continue;
   month(sale.date).sales+=Math.round(item.amount*100);
   if(!p||item.lineType==='service'){if(!p&&item.lineType!=='service')unattributedRevenue+=Math.round(item.amount*100);continue;}
   // Cantidad física sustentada por el historial; las ventas resumidas no se convierten por precio.
   const physical=outputsByLine.get(lineKey(sale.id,ordinal,p.id))||[];
   const quantity=physical.length?physical.reduce((sum,m)=>sum-Math.min(0,Number(m.quantity)),0):null;
   const returned=returnedSales.has(sale.id);
   const known=salesByProduct.get(String(p.id))||{productId:p.id,name:p.name,unit:p.unit,quantity:0,unknown:false,revenue:0};
   if(quantity===null)known.unknown=true;else known.quantity+=quantity;known.revenue+=Math.round(item.amount*100);salesByProduct.set(String(p.id),known);
   const references=(costsByProduct.get(JSON.stringify([String(p.id),p.unit]))||[]).filter(c=>c.date<=sale.date&&(sale.createdAt&&c.at?Date.parse(c.at)<=Date.parse(sale.createdAt):c.date<sale.date));
   margins.push({saleId:sale.id,folio:sale.folio,date:sale.date,productId:p.id,name:item.name||p.name,quantity,unit:p.unit,
    revenue:Number(item.amount),costReference:null,estimatedCost:null,estimatedMargin:null,marginPercent:null,purchaseId:null,
    referenceCount:references.length,reason:returned?'Devolución física registrada':quantity===null?'Cantidad física sin confirmar':
     references.length?'Existen referencias de compra; el costo de las unidades vendidas no está identificado':'Sin referencia de compra anterior'});
  }
 }
 const pending=(inventory.pending||[]).filter(p=>p.state==='pending');
 const days=salesWindow.days;
 const rotation=products.filter(p=>p.active).map(p=>{
  const record=salesByProduct.get(String(p.id)),uncertain=pending.some(r=>r.product_id!=null?String(r.product_id)===String(p.id):r.scope==='category'?String(p.categoryId)===String(r.scope_id):r.scope==='line'?String(p.lineId)===String(r.scope_id):true);
  const productStart=activityCoverage[productActivity(p)].first;
  const lacksCoverage=!days||!productStart||productStart>salesWindow.end||(!record&&productStart>salesWindow.start);
  const quantity=uncertain||record?.unknown||lacksCoverage||businessUnclassifiedRevenue>0?null:record?.quantity??0;
  return {productId:p.id,name:p.name,unit:p.unit,quantity,perDay:quantity!==null&&days&&productStart<=salesWindow.start?quantity/days:null,revenue:(record?.revenue??0)/100,reason:lacksCoverage?'Sin cobertura suficiente':quantity===null?'Salida sin confirmar':'Salida registrada'};
 }).sort((a,b)=>a.unit.localeCompare(b.unit)||(b.quantity??-1)-(a.quantity??-1));
 const stock=inventoryReportRows(inventory.products.filter(p=>ids.has(String(p.productId))),data.categories,data.productLines,activity);
 const lowStock=filterInventoryReport(stock,{state:'need'}).map(r=>{const rate=rotation.find(p=>String(p.productId)===String(r.productId))?.perDay;return {...r,daysRemaining:r.quantity!==null&&rate>0&&days>=28&&!salesWindow.partial?Number(r.quantity)/rate:null};});
 const supplierCosts=candidates.filter(c=>inPeriod(c.date)).map(c=>({...c,name:byId.get(c.productId)?.name??'Producto histórico'})).sort((a,b)=>a.name.localeCompare(b.name)||a.cost-b.cost);
 const preparations=rows.filter(r=>r.nature==='input').map(r=>{
  const movement=preparationByLot.get(`${r.purchase_id}:${r.item_id}`);
  const preparedDate=movement&&movementDate(movement);
  let expected=null;try{const raw=r.intent?.expectedOutput;expected=raw!=null?Number(inventoryConvert(String(raw),r.intent.expectedUnit,r.unit)):null;}catch{/* Rendimiento no representable: se mantiene desconocido. */}
  const actual=n(r.actual_quantity),consumed=n(r.consumedLiters);
  const basis=consumed??n(r.source.quantity);
  if(r.stockedSupply&&consumed!=null&&expected!=null&&n(r.source.quantity)>0&&r.source.unit==='litro')
    expected=expected*consumed/Number(r.source.quantity);
  return {purchaseId:r.purchase_id,itemId:r.item_id,name:r.name,productName:r.productName,state:r.state,voided:r.voided,date:preparedDate||r.date,purchaseDate:r.date,preparedDate:preparedDate||null,consumedLiters:consumed,inputQuantity:r.source.quantity,inputUnit:r.source.unit,expected,actual:n(r.actual_quantity),unit:r.unit,realYield:actual!=null&&basis>0?actual/basis:null,achievement:expected>0&&actual!=null&&basis>0?actual/expected*100:null};
 }).filter(r=>inPeriod(r.date));
 if(activity!=='JARCERIA'){
  const metrics=new Map((inventory.supplies||[]).map(s=>[s.purchasedItemId,s]));
  for(const m of inventory.movements.filter(m=>m.kind==='prepared'&&!reversed.has(m.id)&&m.reference?.consumptionId&&!m.reference?.purchaseLotKey)){
   const supply=metrics.get(m.reference.purchasedItemId),date=movementDate(m);
   if(!supply||!inPeriod(date))continue;
   const actual=n(m.quantity),consumed=n(m.reference.inputLiters);
   const expected=null;
   preparations.push({purchaseId:null,itemId:m.id,name:supply.name,productName:byId.get(m.product_id)?.name,state:'applied',date,purchaseDate:null,preparedDate:date,
    consumedLiters:consumed,inputQuantity:null,inputUnit:'',expected,actual,unit:m.unit,realYield:consumed>0?actual/consumed:null,achievement:expected>0?100*actual/expected:null});
  }
 }
 const pendingPurchases=liveRows.filter(r=>['reconcile','prepare'].includes(r.state)).map(r=>({purchaseId:r.purchase_id,itemId:r.item_id,name:r.name,productName:r.productName,date:r.date,state:r.state,historical:r.historical,nature:r.nature}));
 const legacyCommercialCents=s=>s.total!=null?Math.round(s.total*100):s.items.reduce((sum,i)=>sum+Math.round(i.amount*100),0);
 const paymentRows=activity==='GENERAL'?data.sales.filter(s=>inPeriod(s.date)).map(s=>{const payment=reportedCollection(s);const recharge=s.items.reduce((sum,item)=>sum+(isRecharge(item)?Math.round(item.amount*100):0),0);const commercial=(s.monetary?.calculatedCents??legacyCommercialCents(s))-recharge;return {saleId:s.id,folio:s.folio,date:s.date,payment:s.payment,voided:!!s.voidedAt,commercial:commercial/100,recharge:recharge/100,rounding:(s.monetary?.roundingCents??0)/100,documentTotal:s.total??null,confirmedCollected:payment.confirmed==null?null:payment.confirmed/100,collected:payment.collected==null?null:payment.collected/100,policy:s.monetary?.policyVersion??'Histórica sin política nueva',settlement:payment.status,cents:{commercial,recharge,rounding:s.monetary?.roundingCents??0,collected:payment.collected,confirmed:payment.confirmed}};}):null;
 const sumPayments=(records,key)=>{if(records.some(r=>r.cents[key]===null))return null;const cents=records.reduce((sum,r)=>{if(!Number.isSafeInteger(r.cents[key]))throw Error('Importe fuera de rango.');return sum+BigInt(r.cents[key]);},0n);if(cents>BigInt(Number.MAX_SAFE_INTEGER)||cents< -BigInt(Number.MAX_SAFE_INTEGER))throw Error('Total fuera de rango.');return Number(cents)/100;};
 const payments=paymentRows?{rows:paymentRows,commercial:sumPayments(paymentRows.filter(r=>!r.voided),'commercial'),recharge:sumPayments(paymentRows.filter(r=>!r.voided),'recharge'),rounding:sumPayments(paymentRows.filter(r=>!r.voided),'rounding'),collected:sumPayments(paymentRows.filter(r=>!r.voided),'collected'),confirmedCollected:sumPayments(paymentRows.filter(r=>!r.voided),'confirmed'),voidedCharge:sumPayments(paymentRows.filter(r=>r.voided),'confirmed')}:null;

 const commercial=activity==='GENERAL'&&salesWindow.days?commerceReport(data.sales,salesWindow.start,salesWindow.end,data.products):null;
 return {payments,commercial,coverage,activityCoverage,activityWindows,salesWindow,monthly:monthlyHistory(trend,coverage,from,to,today),activity,from,to,observationDays:days,generatedAt:new Date().toISOString(),automationEnabled:!!purchases?.enabled,inventorySummary:inventoryReportSummary(stock),presentationStock:stock.filter(r=>r.presentationStock),lowStock,rotation,margins,supplierCosts,preparations,pendingPurchases,trends:[...trend.values()].sort((a,b)=>a.month.localeCompare(b.month)).map(r=>({...r,purchases:r.purchases/100,sales:r.sales/100})),unattributedRevenue:unattributedRevenue/100,businessUnclassifiedRevenue:businessUnclassifiedRevenue/100,marginCoverage:{known:margins.filter(r=>r.estimatedMargin!==null).length,unknown:margins.filter(r=>r.estimatedMargin===null).length},limitations:['Los costos de compra y elaboración son referencias. Las salidas no identifican el costo de las unidades vendidas.','Las unidades permanecen separadas; la velocidad de salida no es una razón de rotación contable.','Los saldos desconocidos y los umbrales ausentes no se sustituyen por cero.']};
}
