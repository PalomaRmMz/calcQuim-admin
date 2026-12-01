import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogChoices} from '../server/src/mobile/catalog.mjs';
import {makeLine,repriceLines,requestBody} from '../server/src/mobile/sale.mjs';
import {createMobileSale,correctMobileSale} from '../server/src/mobile/domain.mjs';
import {createWebSale} from '../server/src/services/webPhysicalCapture.mjs';
import {withWebPhysical} from '../src/domain/webSaleCapture.mjs';
import {WHOLESALE_VERSION,webWholesaleFields} from '../src/domain/wholesalePricing.mjs';
import {paymentAmounts,WEB_PAYMENT_POLICY} from '../src/domain/webPayment.mjs';
import {makeRechargeLine} from '../src/domain/phoneRecharge.mjs';
import {COMMERCE_VERSION} from '../src/domain/commerce.mjs';

const product=(id,lineId,price=10,wholesalePrice=7,extra={})=>({id,lineId,name:id,price,wholesalePrice,unit:'litro',active:true,...extra});
const products=[
 product('lavanda','fabuloso'),product('limon','fabuloso'),product('violeta','aroma'),product('coco','aroma'),
 product('normal-only','other',10,8),product('wholesale-only','other',12,7),product('different','fabuloso',12,8),
 product('isolated','fourth',20,16),product('supply','fabuloso',10,7,{inventorySupplyId:'input'}),
 product('hardware','fabuloso',10,7,{activity:'JARCERIA'}),product('no-rate','fabuloso',10,null),
];
const catalog={products,categories:[],priceGroups:[],productLines:['fabuloso','aroma','other','fourth'].map(id=>({id,name:id,active:true})),procurement:{wholesalePricing:{version:WHOLESALE_VERSION,amountPolicy:'wholesale-threshold'}}};
const choices=catalogChoices(catalog);
let serial=0;
function row(id,value,mode='quantity',confirmed=null,webWholesale=true){
 const c=choices.find(c=>c.kind==='product'&&c.refId===id);
 return makeLine(c,c.tariffs[0],mode,value,'row-'+ ++serial,confirmed,{webWholesale:webWholesale?webWholesaleFields(products.find(p=>p.id===id)):null});
}
const rate=(...rows)=>repriceLines(rows).map(r=>r.price);
const body=(lines,payment='Efectivo')=>({...requestBody({lines:repriceLines(lines),payment},{pricingVersion:WHOLESALE_VERSION}),commerceVersion:COMMERCE_VERSION});

test('web uses exact threshold, separate line or complete rate pair, and each configured product rate',()=>{
 assert.deepEqual(rate(row('lavanda',5),row('violeta',4.5)),[10,10]);
 assert.deepEqual(rate(row('lavanda',5),row('violeta',5)),[7,7]);
 assert.deepEqual(rate(row('lavanda',5),row('violeta',5.000001)),[7,7]);
 assert.deepEqual(rate(row('coco',5),row('violeta',5)),[7,7]);
 assert.deepEqual(rate(row('lavanda',5),row('limon',5)),[7,7]);
 assert.deepEqual(rate(row('lavanda',5),row('different',5)),[7,8]);
 assert.deepEqual(rate(row('lavanda',5),row('normal-only',5)),[10,10]);
 assert.deepEqual(rate(row('lavanda',5),row('wholesale-only',5)),[10,12]);
 assert.deepEqual(rate(row('lavanda',5),row('isolated',5)),[10,20]);
 assert.deepEqual(rate(row('lavanda',5),row('no-rate',5)),[7,10]);
});
test('overlap never doubles a row or merges groups transitively, and repeated rows each count once',()=>{
 assert.deepEqual(rate(row('lavanda',5),row('limon',1)),[10,10]);
 assert.deepEqual(rate(row('lavanda',5),row('different',3),row('violeta',2)),[10,12,10]);
 assert.deepEqual(rate(row('lavanda',5),row('different',5),row('violeta',1)),[7,8,10]);
 assert.deepEqual(rate(row('lavanda',5),row('lavanda',5)),[7,7]);
 const draft=[row('lavanda',5),row('violeta',5)];
 assert.deepEqual(rate(...draft),[7,7]);
 assert.deepEqual(rate(...draft.slice(0,1)),[10]);
 assert.deepEqual(rate(draft[0],{...draft[1],quantity:4.5}),[10,10]);
 assert.deepEqual(rate(draft[0],row('isolated',5)),[10,20]);
});
test('commercial exclusions do not contribute liters, price rechecks on server, and cash rounding is unchanged',()=>{
 const excluded=row('supply',10);
 const recharge=makeRechargeLine('12.23','recharge');
 const physical={...row('lavanda',10),...webWholesaleFields(products.find(p=>p.id==='hardware')),activity:'JARCERIA'};
 const service={commerceVersion:COMMERCE_VERSION,activity:'LAVANDERIA',quantity:20,amount:40};
 assert.deepEqual(rate(row('lavanda',5),excluded,physical,service,recharge),[10,10,10,undefined,undefined]);
 const lines=[row('lavanda',5),row('violeta',5),recharge];
 const request=body(lines);
 const [sale]=createWebSale([],request,catalog,0,true);
 assert.deepEqual(sale.items.map(i=>i.amount),[35,35,12.23]);
 assert.equal(paymentAmounts(sale.items,'Efectivo',WEB_PAYMENT_POLICY).collectedCents,8200);
 assert.throws(()=>createWebSale([],{...request,items:request.items.map((item,n)=>n?item:{...item,price:10})},catalog,0,true),/tarifa autom/i);
});
test('amount is authoritative, only explicit matching liters resolve mixed ambiguity',()=>{
 assert.throws(()=>rate(row('lavanda',5),row('violeta',35,'amount')),/ambiguo/);
 const selected=repriceLines([row('lavanda',5),row('violeta',35,'amount','5')]);
 const amount=withWebPhysical(selected[1],'5','manual');
 const payload=body([selected[0],amount]);
 payload.items[1].webPhysicalQuantity=amount.webPhysicalQuantity;
 const [sale]=createWebSale([],payload,catalog,0,true);
 assert.deepEqual(sale.items.map(l=>[l.price,l.amount,l.quantity]),[[7,35,5],[7,35,5]]);
 assert.deepEqual(rate(row('lavanda',5),row('violeta',40,'amount','4')),[10,10]);
 assert.deepEqual(rate(row('lavanda',35,'amount'),row('violeta',35,'amount')),[7,7]);
});
test('a recovered draft is repriced from inputs; old web and Android snapshots retain their contract',()=>{
 const rows=[row('lavanda',5),row('violeta',5)];
 const recovered=JSON.parse(JSON.stringify(repriceLines(rows)));
 assert.deepEqual(rate(...recovered),[7,7]);
 const changed=[recovered[0],{...recovered[1],quantity:4.5}];
 assert.throws(()=>requestBody({lines:changed,payment:'Efectivo'},{pricingVersion:WHOLESALE_VERSION}),/c.lculo anterior/);
 assert.deepEqual(rate(...changed),[10,10]);
 const oldRows=[row('lavanda',5,'quantity',null,false),row('violeta',5,'quantity',null,false)];
 const [old]=createMobileSale([],body(oldRows),catalog);
 assert.deepEqual(old.items.map(i=>i.price),[10,10]);
 assert.deepEqual(correctMobileSale([old],old.id,{values:['5','6'],reason:'QA',physicalTreatment:'apply_difference'})[0].items.map(i=>i.price),[10,10]);
 const [current]=createWebSale([],body(rows),catalog);
 const revised=correctMobileSale([current],current.id,{values:['5','4.5'],reason:'QA',physicalTreatment:'apply_difference'})[0];
 assert.deepEqual(revised.items.map(i=>i.price),[10,10]);
 assert.equal(revised.originalReceipt.total,70);
});
