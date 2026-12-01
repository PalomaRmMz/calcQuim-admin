import {presentationStock} from '../repositories/presentationInventory.mjs';
import {readSalesHistory,readOfficialSale} from '../repositories/salesHistory.mjs';
import {webPaymentSnapshot,configureWebPayment} from './webPayment.mjs';
import {purchaseInventoryView,receiveHardwarePurchase,syncHardwarePurchaseEdit} from './purchaseInventory.mjs';
import {packEnabled} from '../repositories/packInventory.mjs';
import {syncProductInitialInventory} from './productInitialInventory.mjs';
import { createHash } from 'node:crypto';
import { schemaName } from '../db/migrate.mjs';
import { readDataset, writeDataset, insertSupplyInventoryProduct } from '../repositories/dataset.mjs';
import { ApiError, executeCommand } from './commands.mjs';
import { inventoryAvailable,readInventory,inventoryPolicy } from '../repositories/inventory.mjs';
import { inventoryCommands,executeInventoryCommand,syncInventory } from './inventory.mjs';
import {isRecharge} from '../../../src/domain/phoneRecharge.mjs';

// Serialización canónica para claves de idempotencia, independiente del orden de propiedades JSON.
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value==='object') return `{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export function createDatasetService(pool, schema='calcquim_sandbox',purpose='synthetic') {
  schema=schemaName(schema);
  if(!['synthetic','operational'].includes(purpose))throw new Error('Purpose no autorizado.');
  const presentationView=async c=>{const rows=await presentationStock(c);return rows.length?{presentationInventoryProductIds:[...new Set(rows.map(row=>row.productId))]}:{};};
  const paymentView=async c=>{const p=await webPaymentSnapshot(c);return p.enabled?{webPaymentPolicy:{enabled:true,version:p.policy_version}}:{};};
  const inventoryPending=async c=>await inventoryAvailable(c)?(await c.query("SELECT sale_id AS \"saleId\",ordinal,scope,reason FROM inventory_pending WHERE state='pending' ORDER BY sale_id,ordinal")).rows:[];
  const read=(c,lock=false)=>readDataset(c,lock,purpose==='operational'?'operational':false);
  async function transaction(callback, readOnly=false) {
    let c;
    try {c=await pool.connect();}
    catch {throw new ApiError(503,'DATABASE_UNAVAILABLE','PostgreSQL no está disponible.');}
    try {
      await c.query(readOnly?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
      await c.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
      const value=await callback(c);
      await c.query('COMMIT'); return value;
    } catch(error) {await c.query('ROLLBACK'); throw error;}
    finally {c.release();}
  }
  return {
    salesHistory:q=>transaction(c=>readSalesHistory(c,q,purpose),true),
    officialSale:(id,q)=>transaction(c=>readOfficialSale(c,id,q,purpose),true),
    read:()=>transaction(async c=>({...await read(c),...await paymentView(c),...await presentationView(c),inventoryPending:await inventoryPending(c),inventoryEnabled:await inventoryAvailable(c)?(await inventoryPolicy(c)).sales_enabled:false}),true),
    purchaseInventory:()=>transaction(async c=>purchaseInventoryView(c,(await read(c)).data),true),
    operations:()=>transaction(async c=>{const snapshot=await read(c);return {data:snapshot.data,revision:snapshot.revision,inventory:await readInventory(c,snapshot.data),purchases:await purchaseInventoryView(c,snapshot.data)};},true),
    inventory:()=>transaction(async c=>readInventory(c,(await read(c)).data),true),
    exportSnapshot:()=>transaction(async c=>{
      const {data,revision}=await read(c);
      const {products,supplies}=await readInventory(c,data);
      return {
        data,revision,
        inventory:{
          products:products.map(({productId,unit,quantity,presentationStock})=>({productId,unit,quantity,presentationStock})),
          supplies:supplies?.map(({productId,totalLiters,closed,bottleLiters})=>({productId,totalLiters,closed,bottleLiters})),
        },
      };
    },true),
    inventoryOperationStatus:key=>transaction(async c=>{
      const row=(await c.query('SELECT request_hash,response FROM idempotency_requests WHERE request_key=$1',[key])).rows[0];
      return row ? {requestHash:row.request_hash,response:row.response} : null;
    },true),
    mobileStatus:key=>transaction(async c=>{
      const row=(await c.query('SELECT response FROM idempotency_requests WHERE request_key=$1',['mobile:'+key])).rows[0];
      const snapshot=await read(c);
      return row?.response?.cancelled?{status:'cancelled',...row.response}:row?.response?.receipt?{receipt:row.response.receipt,revision:snapshot.revision,generation:snapshot.generation,inventoryPending:(await inventoryPending(c)).filter(p=>p.saleId===row.response.receipt.id)}:{status:'not_found'};
    },true),
    cancelMobileAttempt:(key,input,principal)=>transaction(async c=>{
      const current=await read(c,true); // Same lock as sale creation: cancellation and late POST cannot both win.
      if(input.generation!==current.generation)throw new ApiError(409,'GENERATION_CHANGED','Verifica el envío en el conjunto de datos original.');
      const previous=(await c.query('SELECT response FROM idempotency_requests WHERE request_key=$1',['mobile:'+key])).rows[0]?.response;
      if(previous?.receipt)return {receipt:previous.receipt,revision:current.revision,generation:current.generation};
      if(previous?.cancelled)return {status:'cancelled',...previous};
      if(input.linkedSaleId){const sale=current.data.sales.find(s=>String(s.id)===String(input.linkedSaleId)&&s.origin==='WEB'&&!s.voidedAt);if(!sale)throw new ApiError(422,'INVALID_WEB_LINK','Selecciona una venta web vigente por su identificador exacto.');}
      const response={cancelled:true,reason:input.reason,linkedSaleId:input.linkedSaleId||null,at:new Date().toISOString(),responsibleId:principal.id};
      await c.query('INSERT INTO idempotency_requests(request_key,request_hash,response) VALUES($1,$2,$3)',['mobile:'+key,createHash('sha256').update('cancelled:'+key).digest('hex'),JSON.stringify(response)]);
      await c.query("INSERT INTO inventory_changes(action,reference) VALUES('mobile_attempt_reconciled',$1)",[JSON.stringify({operationId:key,...response,channel:'MOVIL'})]);
      return {status:'cancelled',...response};
    }),
    async command({name,args,revision,generation,requestKey,channel='WEB'}) {
      if((name==='createMobileSale'&&channel!=='MOVIL')||(name==='createCommercialSale'&&channel!=='WEB'))throw new ApiError(403,'CHANNEL_FORBIDDEN','Canal no autorizado.');
      if (!Number.isSafeInteger(revision)||typeof generation!=='string'||!requestKey||!/^[a-zA-Z0-9:_-]{8,150}$/.test(requestKey)) throw new ApiError(400,'INVALID_PRECONDITION','Se requieren revisión, generación y clave de idempotencia.');
      const hash=createHash('sha256').update(canonical({name,args,generation})).digest('hex');
      return transaction(async c=>{
        const current=await read(c,true);
        if(['createMobileSale','correctMobileSale'].includes(name)&&!(await c.query('SELECT 1 FROM schema_migrations WHERE version=7')).rowCount)throw new ApiError(503,'MOBILE_SCHEMA_PENDING','La integración móvil requiere una migración autorizada.');
        const previous=(await c.query('SELECT * FROM idempotency_requests WHERE request_key=$1',[requestKey])).rows[0];
        if(previous) {
          if(previous.request_hash!==hash) throw new ApiError(409,'IDEMPOTENCY_CONFLICT','La clave ya corresponde a otra operación.');
          // Se devuelve resultado original y estado actual para no regresar la vista a una revisión antigua.
          return {...current,...await paymentView(c),...await presentationView(c),result:previous.response,replayed:true,inventoryPending:await inventoryPending(c),inventoryEnabled:await inventoryAvailable(c)?(await inventoryPolicy(c)).sales_enabled:false};
        }
        if(current.generation!==generation||current.revision!==revision) throw new ApiError(412,'STALE_DATA','Los datos cambiaron. Recarga antes de guardar.');
        if(channel==='MOVIL'&&['correctMobileSale','voidSale'].includes(name)&&current.data.sales.some(s=>s.id===args[0]&&s.items.some(i=>i.presentationSnapshot?.supplyInventory||isRecharge(i))))
          throw new ApiError(403,'CHANNEL_FORBIDDEN','Gestiona esta venta en Nexo Web.');
        let result;
        const before=structuredClone(current.data);
        try {
          if(name==='configureWebPaymentPolicy')result=await configureWebPayment(c,args[0]);
          else if(inventoryCommands.includes(name))result={ok:true,...await executeInventoryCommand(c,current.data,name,args)};
          else {const policy=await webPaymentSnapshot(c);result=executeCommand(current.data,current.counters,name,args,{phoneRechargeEnabled:current.phoneRechargeEnabled,webPaymentEnabled:channel==='WEB'&&policy.enabled,mobilePaymentEnabled:channel==='MOVIL'&&policy.enabled&&(purpose==='synthetic'||purpose==='operational'&&process.env.CALCQUIM_MOBILE_OPERATIONAL_AUTHORIZED==='yes'&&process.env.CALCQUIM_MOBILE_COMMERCE_AUTHORIZED==='yes'),webPaymentVersion:policy.policy_version});}
        }
        catch(error) {if(error instanceof ApiError) throw error; throw new ApiError(422,'DOMAIN_VALIDATION',error.message);}
        if(name==='configureWebPaymentPolicy'){await c.query('UPDATE dataset_state SET revision=revision+1 WHERE singleton=true');}
        else if(name==='enableSupplyInventory')await insertSupplyInventoryProduct(c,current.data.products.at(-1),current.data.products.length-1);
        else if(inventoryCommands.includes(name)) { if(JSON.stringify(before)!==JSON.stringify(current.data))await writeDataset(c,current.data,current.counters); else await c.query('UPDATE dataset_state SET revision=revision+1 WHERE singleton=true'); }
        else {await writeDataset(c,current.data,current.counters);await syncProductInitialInventory(c,before,current.data,name,args,{channel});await syncInventory(c,before,current.data,name,args);
          if(name==='saveHardwarePurchase'||name==='editHardwarePurchase'){
            for(const {id,minimum} of result.createdProducts){
              const product=current.data.products.find(p=>p.id===id);
              const presentations=current.data.procurement.presentations.filter(p=>p.productId===id);
              const packIndex=presentations.findIndex(p=>p.unit==='paquete'&&Number(p.factor)>1);
              // Establish a zero opening balance. Only the purchase receipts add stock.
              const initialInventory={quantity:'0',unit:product.unit,observations:'Saldo de apertura antes de la primera compra'};
              if(packIndex>=0&&await packEnabled(c))initialInventory.physicalComposition={presentationIndex:packIndex,closedPackages:'0',looseUnits:'0'};
              await syncProductInitialInventory(c,{products:current.data.products.filter(p=>p.id!==id)},current.data,'saveHardwareProductBundle',[{minimum,initialInventory}],{channel});
            }
            if(name==='editHardwarePurchase')await syncHardwarePurchaseEdit(c,before,current.data,result.purchaseId,args[0].inventoryCorrection,result.createdProducts);
            else await receiveHardwarePurchase(c,current.data,result);
          }
          if(name==='voidSale') {
            const sale=current.data.sales.find(s=>s.id===args[0]);
            sale.history=[...(sale.history||[]),{action:'voided',channel,at:new Date().toISOString()}];
            await c.query('UPDATE sales SET record=$2 WHERE id=$1',[String(sale.id),JSON.stringify({...sale,items:[]})]);
          }}
        await c.query('INSERT INTO idempotency_requests(request_key,request_hash,response) VALUES($1,$2,$3)',[requestKey,hash,JSON.stringify(result)]);
        return {...current,...await paymentView(c),...await presentationView(c),revision:current.revision+1,result,replayed:false,inventoryPending:await inventoryPending(c),inventoryEnabled:await inventoryAvailable(c)?(await inventoryPolicy(c)).sales_enabled:false};
      });
    },
  };
}
