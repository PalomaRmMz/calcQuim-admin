import test from 'node:test';
import assert from 'node:assert/strict';
import {latestCompleteComparison} from '../src/domain/reportHistory.mjs';
import {operationsReport} from '../src/domain/operationsReport.mjs';
const fixture=()=>({data:{products:[{id:1,name:'Líquido QA',unit:'litro',price:20,active:true},{id:2,name:'Escoba QA',unit:'pieza',activity:'JARCERIA',active:true}],categories:[],productLines:[],sales:[{id:'sale',folio:'QA',date:'2026-11-06',createdAt:'2026-11-06T15:00:00Z',items:[{productId:1,name:'Líquido QA',quantity:2,unit:'litro',amount:40,activity:'LIMPIEZA',lineType:'physical'}]}],procurement:{purchases:[{id:'buy',date:'2026-11-05',total:100,activity:'LIMPIEZA',items:[]}]}},inventory:{products:[{productId:1,name:'Líquido QA',unit:'litro',quantity:'3',minimum:'5',usualBatch:'20'},{productId:2,name:'Escoba QA',unit:'pieza',quantity:null,minimum:null,usualBatch:null}],movements:[{id:'out',sale_id:'sale',sale_ordinal:0,product_id:'1',kind:'sale',quantity:'-2'}],pending:[]},purchases:{enabled:true,rows:[{purchase_id:'buy',item_id:'i',product_id:'1',activity:'LIMPIEZA',state:'applied',nature:'finished',source:{total:100,quantity:10,unit:'litro'},actual_quantity:'10',unit:'litro',date:'2026-11-05',updated_at:'2026-11-05T12:00:00Z',supplierId:'s',supplierName:'Proveedor QA',productName:'Líquido QA',name:'Líquido QA',voided:false}]}});
test('prior paid costs remain references and stock thresholds and units stay separated',()=>{
 const input=fixture(),before=structuredClone(input),r=operationsReport(input,{activity:'GENERAL',from:'2026-11-01',to:'2026-11-06'});
 assert.equal(r.margins[0].referenceCount,1);assert.equal(r.margins[0].estimatedCost,null);assert.equal(r.margins[0].estimatedMargin,null);assert.equal(r.margins[0].marginPercent,null);
 assert.equal(r.inventorySummary.low,1);assert.equal(r.inventorySummary.unknown,1);assert.equal(r.inventorySummary.unconfigured,1);
 assert.deepEqual(r.trends,[{month:'2026-11',purchases:100,sales:40}]);assert.equal(r.rotation.find(p=>p.unit==='pieza').quantity,null);assert.deepEqual(input,before);
});
test('missing, future and voided acquisition costs never become valid margin zeroes',()=>{
 for(const change of [s=>s.purchases.rows=[],s=>s.purchases.rows[0].updated_at='2026-11-07T00:00:00Z',s=>s.purchases.rows[0].voided=true,s=>s.purchases.rows[0].removed=true,s=>s.inventory.movements=[]]){
  const f=fixture();change(f);const r=operationsReport(f,{from:'2026-11-01',to:'2026-11-06'});assert.equal(r.margins[0].estimatedMargin,null);assert.equal(r.marginCoverage.unknown,1);
 }
});
test('pending breakdowns and returns preserve uncertainty; no cross-activity totals',()=>{
 const f=fixture();f.inventory.pending=[{state:'pending',product_id:'1',scope:'product',scope_id:'1'}];f.inventory.movements.push({id:'return',kind:'return',sale_id:'sale',product_id:'1',quantity:'1'});
 const r=operationsReport(f,{from:'2026-11-01',to:'2026-11-06'});assert.equal(r.rotation[0].quantity,null);assert.equal(r.margins[0].estimatedMargin,null);
 const hardware=operationsReport(f,{activity:'JARCERIA',from:'2026-11-01',to:'2026-11-06'});assert.equal(hardware.margins.length,0);assert.equal(hardware.supplierCosts.length,0);assert.equal(hardware.trends.length,0);
 assert.throws(()=>operationsReport(f,{from:'2026-11-07',to:'2026-11-01'}));
});
test('real preparation yield only exists after confirmation, with pending purchase visibility',()=>{
 const f=fixture();f.purchases.rows[0]={...f.purchases.rows[0],nature:'input',state:'prepare',actual_quantity:null,source:{quantity:1,unit:'litro',total:100},intent:{expectedOutput:20,expectedUnit:'litro'}};
 let r=operationsReport(f,{from:'2026-11-01',to:'2026-11-06'});assert.equal(r.preparations[0].actual,null);assert.equal(r.preparations[0].realYield,null);assert.equal(r.pendingPurchases.length,1);assert.equal(r.supplierCosts.length,0);
 f.purchases.rows[0].state='applied';f.purchases.rows[0].actual_quantity='18';r=operationsReport(f,{from:'2026-11-01',to:'2026-11-06'});assert.equal(r.preparations[0].realYield,18);assert.equal(r.preparations[0].achievement,90);
});
test('unclassified historic income belongs only to the general financial trend and preserves uncertain rotation',()=>{
 const f=fixture();f.data.sales.push({id:'legacy',date:'2026-11-06',items:[{name:'Venta resumida',amount:30}]});
 const general=operationsReport(f,{activity:'GENERAL',from:'2026-11-01',to:'2026-11-06'}),cleaning=operationsReport(f,{activity:'LIMPIEZA',from:'2026-11-01',to:'2026-11-06'});
 assert.equal(general.trends[0].sales,70);assert.equal(cleaning.trends[0].sales,40);assert.equal(cleaning.businessUnclassifiedRevenue,30);assert.equal(cleaning.rotation[0].quantity,null);
});

test('independent recorded history, partial periods and eligible zeroes across 14 months',()=>{
 const f=fixture();
 const dates=['2026-10-30','2026-11-12','2026-12-31','2027-01-27','2027-04-30','2027-10-30','2027-12-02'];
 f.data.sales=dates.map((date,i)=>({...f.data.sales[0],id:String(i),date}));
 f.data.procurement.purchases[0].date='2026-08-05';
 const result=(from,to,today)=>operationsReport(f,{activity:'GENERAL',from,to,today});
 const early=result('2026-08-01','2027-01-27','2027-01-27');
 assert.equal(early.salesWindow.days,90);
 assert.deepEqual(early.monthly[0],{month:'2026-08',sales:{amount:null,status:'unavailable'},purchases:{amount:100,status:'partial'}});
 assert.deepEqual(early.monthly[2].sales,{amount:40,status:'partial'});
 assert.deepEqual(early.monthly[3].sales,{amount:40,status:'complete'});
 assert.deepEqual(early.monthly.at(-1).sales,{amount:40,status:'partial'});
 assert.equal(early.commercial.total,160);
 assert.deepEqual(latestCompleteComparison(early.monthly,'sales'),{previous:'2026-11',current:'2026-12',difference:0});
 const later=result('2026-08-01','2027-12-02','2027-12-02');
 assert.deepEqual(later.monthly.find(r=>r.month==='2027-02').sales,{amount:0,status:'complete'});
 assert.equal(later.commercial.total,280);
 const before=result('2026-08-01','2026-09-30','2027-12-02');
 assert.equal(before.commercial,null);
 assert.equal(latestCompleteComparison(before.monthly,'sales'),null);
 assert.equal(before.observationDays,null);
 assert.ok(before.rotation.every(r=>r.quantity===null));
});

test('preparation date follows the active inventory movement instead of the purchase date',()=>{
 const f=fixture();
 f.purchases.rows[0]={...f.purchases.rows[0],nature:'input',actual_quantity:'18',intent:{expectedOutput:20,expectedUnit:'litro'}};
 f.inventory.movements.push({id:'old-preparation',kind:'prepared',occurred_at:'2026-11-10T20:00:00Z',reference:{purchaseLotKey:'buy:i'}},
 {id:'reverse',kind:'reversal',reversal_of:'old-preparation'},
 {id:'new-preparation',kind:'prepared',occurred_at:'2026-11-18T02:00:00Z',reference:{purchaseLotKey:'buy:i'}});
 const r=operationsReport(f,{from:'2026-11-17',to:'2026-11-17',today:'2026-11-27'});
 assert.equal(r.preparations.length,1);
 assert.equal(r.preparations[0].purchaseDate,'2026-11-05');
 assert.equal(r.preparations[0].preparedDate,'2026-11-17');
 assert.equal(r.preparations[0].achievement,90);
 assert.equal(operationsReport(f,{from:'2026-11-10',to:'2026-11-10',today:'2026-11-27'}).preparations.length,0);
});


test('two sourcing routes do not assign the newest acquisition cost to a sale',()=>{
 const f=fixture(), old=f.purchases.rows[0];
 old.source.total=60; old.actual_quantity='4';
 f.purchases.rows.push({...old,purchase_id:'base',source:{total:70},actual_quantity:'19',
  nature:'input',updated_at:'2026-11-06T12:00:00Z'});
 f.data.sales[0].items[0].amount=20;
 const r=operationsReport(f);
 assert.equal(r.margins[0].referenceCount,2);
 assert.equal(r.margins[0].estimatedMargin,null);
 assert.equal(r.margins[0].marginPercent,null);
 assert.deepEqual(r.supplierCosts.map(c=>[c.nature,c.cost]),[['input',70/19],['finished',15]]);
});

test('confirmed grouped allocations classify only an unambiguous activity',()=>{
 const f=fixture(),sale=f.data.sales[0];
 sale.items=[{name:'Grupo',amount:87,quantity:5,unit:'litro'}];
 sale.breakdowns={0:[{productId:1,quantity:'5'}]};
 const result=()=>operationsReport(f,{activity:'GENERAL'});
 const classified=result();
 assert.equal(classified.commercial.byActivity.LIMPIEZA,87);
 assert.equal(classified.businessUnclassifiedRevenue,0);
 assert.equal(classified.trends[0].sales,87);
 sale.breakdowns[0].push({productId:2,quantity:'1'});
 assert.equal(result().commercial.byActivity.SIN_CLASIFICAR,87);
 sale.breakdowns[0]=[{productId:99,quantity:'5'}];
 assert.equal(result().commercial.byActivity.SIN_CLASIFICAR,87);
});
