import {useMemo,useRef,useState} from 'react';
import {Autocomplete,Button,Dialog,DialogActions,DialogContent,TextField} from '@mui/material';
import {catalogChoices,searchChoices} from '../../server/src/mobile/catalog.mjs';
import {makeLine,money,repriceLines,requestBody,total} from '../../server/src/mobile/sale.mjs';
import {COMMERCE_VERSION} from '../domain/commerce.mjs';
import {laundryOptions} from '../domain/laundryPricing.mjs';
import {assertSaleDraftGeneration} from '../domain/saleDraftGuard.mjs';
import {captureUnit,suggestedPhysical,webCaptureChoices,withWebPhysical} from '../domain/webSaleCapture.mjs';
import {paymentAmounts,WEB_PAYMENT_POLICY} from '../domain/webPayment.mjs';
import {wholesaleSettings} from '../domain/wholesalePricing.mjs';
import {unitLabel} from '../utils/units.js';
import {isRecharge,makeRechargeLine,PHONE_RECHARGE,RECHARGE_KEY,RECHARGE_NAME} from '../domain/phoneRecharge.mjs';
import ModalHeader from './ModalHeader';
import WebMoneyBreakdown from './WebMoneyBreakdown';
import '../styles/components/SaleFormModal.css';

const discreteUnits=new Set(['pieza','rollo','paquete','envase','botella','bolsa']);
const wholeQuantity=tariff=>tariff?.presentation?.integerOnly??discreteUnits.has(captureUnit(tariff));
const selectedTariff=(choices,row)=>choices.get(row.choiceKey)?.tariffs.find(tariff=>tariff.key===row.tariffKey);
const fixedQuantity=(choice,tariff)=>choice?.activity==='JARCERIA'||Boolean(tariff?.presentation);
const allowsModeSelection=(choice,tariff)=>Boolean(tariff)&&!fixedQuantity(choice,tariff)&&!tariff.service;
const captureMode=(row,choice,tariff)=>fixedQuantity(choice,tariff)?'quantity':row.mode;
const showsPhysical=(row,choice,tariff)=>allowsModeSelection(choice,tariff)&&row.mode==='amount';
const rechargeChoice={key:RECHARGE_KEY,kind:PHONE_RECHARGE,name:RECHARGE_NAME,displayName:RECHARGE_NAME,tariffs:[]};

function calculateTicket(rows,choices){
 const errors=new Map(),draft=[];
 for(const row of rows){
  const choice=choices.get(row.choiceKey),tariff=choice?.tariffs.find(option=>option.key===row.tariffKey);
  if(choice?.kind===PHONE_RECHARGE){
   try{draft.push(makeRechargeLine(row.value,row.id));}catch(error){errors.set(row.id,error.message);}
   continue;
  }
  if(!tariff){errors.set(row.id,'Selecciona una tarifa disponible.');continue;}
  if(!row.value){errors.set(row.id,'Captura una cantidad o importe.');continue;}
  try{
   const {service}=tariff;
   const mode=captureMode(row,choice,tariff);
   const value=row.value;
   if(mode==='quantity'&&wholeQuantity(tariff)&&!Number.isInteger(Number(value)))throw Error('Captura unidades enteras.');
   if(service?.id==='fc:service:especial'&&!row.description.trim())throw Error('Describe brevemente el trabajo.');
   draft.push(makeLine(choice,tariff,mode,value,row.id,null,{addons:row.addons,description:row.description,webWholesale:choice.webWholesale}));
  }catch(error){errors.set(row.id,error.message);}
 }
 const byId=new Map(rows.map(row=>[row.id,row]));
 let priced,issue='';
 try{priced=repriceLines(draft);}
 catch(error){
  if(/ambigu/i.test(error.message)&&draft.some(line=>!isRecharge(line)&&!line.commerceVersion&&line.entryMode==='amount'&&byId.get(line.id).physical)){
   try{priced=repriceLines(draft.map(line=>!isRecharge(line)&&!line.commerceVersion&&line.entryMode==='amount'
    ?{...line,confirmedQuantity:byId.get(line.id).physical||null}:line));}
   catch(retryError){issue=retryError.message;}
  }else issue=error.message;
 }
 const lines=(priced??[]).map(line=>{
  if(isRecharge(line)||line.commerceVersion||line.entryMode!=='amount')return line;
  const manual=byId.get(line.id).physical;
  try{return withWebPhysical(line,manual||suggestedPhysical(line),manual?'manual':'suggested');}
  catch(error){errors.set(line.id,error.message);return line;}
 });
 return {lines,errors,issue};
}

export default function CommercialSaleForm({snapshot,onSave,onClose,onRefresh}){
 const [query,setQuery]=useState(''),[selection,setSelection]=useState(null),[rows,setRows]=useState([]);
 const [rechargeAmount,setRechargeAmount]=useState('');
 const [payment,setPayment]=useState('Efectivo'),[error,setError]=useState(''),[busy,setBusy]=useState(false),[stale,setStale]=useState(false);
 const [draftGeneration]=useState(snapshot.generation);
 const searchInput=useRef(null),saving=useRef(false);
 const wholesale=wholesaleSettings(snapshot.data);
 const choices=useMemo(()=>{
  const available=webCaptureChoices(catalogChoices(snapshot.data).filter(c=>['product','presentation','service'].includes(c.kind)),snapshot.data.products);
  return snapshot.phoneRechargeEnabled?[...available,rechargeChoice]:available;
 },[snapshot.data,snapshot.phoneRechargeEnabled]);
 const choiceByKey=useMemo(()=>new Map(choices.map(choice=>[choice.key,choice])),[choices]);
 const matches=query.trim()?searchChoices(choices,query).slice(0,30):[];
 const {lines,errors,issue}=useMemo(()=>calculateTicket(rows,choiceByKey),[rows,choiceByKey]);
 const lineById=new Map(lines.map(line=>[line.id,line]));
 const policy=snapshot.webPaymentPolicy?.enabled?snapshot.webPaymentPolicy.version:null;
 let paymentPreview=null, ticketTotal=0, paymentError='';
 try {
  ticketTotal=total(lines);
  if(policy&&lines.length)paymentPreview=paymentAmounts(lines,payment,policy);
 }catch(error){paymentError=error.message;}
 const canSave=rows.length>0&&rows.length<=200&&!errors.size&&!issue&&!paymentError&&!busy&&snapshot.generation===draftGeneration;
 const selectingRecharge=selection?.kind===PHONE_RECHARGE;
 let rechargeError='';
 if(selectingRecharge&&rechargeAmount)try{makeRechargeLine(rechargeAmount,'preview');}catch(error){rechargeError=error.message;}
 const canAdd=selection&&!busy&&rows.length<200&&(!selectingRecharge||rechargeAmount&&!rechargeError);
 const invalidMessage=rows.map(row=>({row,message:errors.get(row.id)})).find(entry=>entry.message);
 const showPhysicalColumn=rows.some(row=>showsPhysical(row,choiceByKey.get(row.choiceKey),selectedTariff(choiceByKey,row)));
 const showDescriptionColumn=rows.some(row=>selectedTariff(choiceByKey,row)?.service?.priceMode==='custom');
 const showProductColumns=rows.some(row=>row.choiceKey!==RECHARGE_KEY);
 const showModeColumn=rows.some(row=>{
  const choice=choiceByKey.get(row.choiceKey);
  const tariff=selectedTariff(choiceByKey,row);
  return allowsModeSelection(choice,tariff)||(tariff?.service&&laundryOptions(tariff.service).length>1&&tariff.service.priceMode!=='custom');
 });

 function add(){
  if(!canAdd)return;
  const choice=choiceByKey.get(selection.key);
  if(!choice)return;
  const tariff=choice.tariffs.length===1?choice.tariffs[0]:null;
  const row={id:crypto.randomUUID(),choiceKey:choice.key,displayName:choice.displayName,
   tariffKey:tariff?.key??'',mode:selectingRecharge||tariff?.service?.priceMode==='custom'?'amount':'quantity',
   value:selectingRecharge?rechargeAmount:'',physical:'',addons:tariff?.service?laundryOptions(tariff.service)[0]?.addons??[]:[],description:''};
  setRows(current=>[...current,row]);
  setSelection(null);
  setQuery('');
  setRechargeAmount('');
  setError('');
  searchInput.current?.focus();
 }
 function update(id,patch){
  setRows(current=>current.map(row=>row.id===id?{...row,...patch}:row));
  setError('');
 }
 async function save(){
  if(saving.current||!canSave)return;
  saving.current=true;
  setBusy(true);
  setError('');
  try{
   assertSaleDraftGeneration(draftGeneration,snapshot);
   const body=requestBody({lines,payment},{...snapshot,pricingVersion:wholesale?.version??'admin-sales-normal-v1'});
   body.items=body.items.map((row,n)=>({...row,...(lines[n].webPhysicalQuantity?{webPhysicalQuantity:lines[n].webPhysicalQuantity}:{})}));
   const result=await onSave({...body,commerceVersion:COMMERCE_VERSION,...(policy?{webPaymentPolicyVersion:WEB_PAYMENT_POLICY}:{})});
   if(result.ok)onClose();
   else {setError(result.message);setStale(result.code==='STALE_DATA');}
  }catch(error){setError(error.message);}
  finally{saving.current=false;setBusy(false);}
 }
 async function refreshDraft(){
  if(busy||!onRefresh)return;
  setBusy(true);
  try{
   const result=await onRefresh();
   if(!result?.ok)throw Error(result?.message||'No se pudo actualizar el catálogo.');
   assertSaleDraftGeneration(draftGeneration,result.snapshot);
   setStale(false);
   setError('Catálogo actualizado. Revisa los importes antes de registrar.');
  }catch(error){setError(error.message);}
  finally{setBusy(false);}
 }

 return <Dialog className="app-dialog" open fullWidth maxWidth="md" onClose={busy?undefined:onClose} PaperProps={{className:'sale-modal'}} aria-labelledby="commercial-sale-title">
  <ModalHeader titleId="commercial-sale-title" title="Registrar venta" onClose={busy?()=>{}:onClose}/>
  <DialogContent className="sale-modal-body">
   {error&&<p role="alert" className={error.startsWith('Catálogo actualizado.')?'alert alert-info':'alert alert-danger'}>{error}</p>}
   {stale&&onRefresh&&<Button disabled={busy} onClick={refreshDraft}>Actualizar catálogo</Button>}
   <div className={`sale-ticket-search${selectingRecharge?' sale-ticket-search-recharge':''}`}>
    <Autocomplete size="small" value={selection} inputValue={query} disabled={busy} options={matches}
     onInputChange={(_,text,reason)=>{setQuery(text);if(reason==='input')setSelection(null);}}
     onChange={(_,choice)=>{setSelection(choice);setRechargeAmount('');if(choice)setQuery(choice.displayName);}}
     filterOptions={options=>options} getOptionLabel={choice=>choice.displayName} getOptionKey={choice=>choice.key}
     isOptionEqualToValue={(a,b)=>a.key===b.key} noOptionsText={query.trim()?'Sin coincidencias':'Escribe para buscar'}
     renderOption={(props,choice)=>{const {key,...rest}=props;return <li key={key} {...rest}><div>{choice.displayName}
      {choice.tariffs.length>0&&<small className="d-block text-muted">{choice.tariffs.map(t=>t.service?.priceMode==='custom'?'Precio personalizado':money(t.price)+' / '+captureUnit(t)).join(' · ')}</small>}
     </div></li>;}}
     renderInput={params=><TextField {...params} inputRef={searchInput} autoFocus label="Buscar producto o servicio"/>}/>
    {selectingRecharge&&<TextField size="small" label="Importe de la recarga" value={rechargeAmount} disabled={busy}
     error={!!rechargeError} helperText={rechargeError} autoComplete="off" slotProps={{htmlInput:{inputMode:'decimal'}}}
     onChange={event=>setRechargeAmount(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();add();}}}/>}
    <Button type="button" aria-label="Agregar a la venta" variant="contained" disabled={!canAdd} onClick={add}>Agregar</Button>
   </div>
   {rows.length>0&&<div className="table-responsive sale-items sale-ticket-scroll">
    <table className={`table align-middle sale-ticket-table ${showPhysicalColumn?'sale-ticket-table-physical':''}`}>
     <thead><tr><th scope="col">Concepto</th>{showModeColumn&&<th scope="col">Modo</th>}<th scope="col">{showProductColumns?(rows.every(row=>fixedQuantity(choiceByKey.get(row.choiceKey),selectedTariff(choiceByKey,row)))?'Cantidad':'Cantidad / importe'):'Importe'}</th>
      {showPhysicalColumn&&<th scope="col">Cantidad física</th>}{showDescriptionColumn&&<th scope="col">Descripción</th>}
      <th scope="col" className="sale-ticket-subtotal">Subtotal</th><th scope="col"><span className="visually-hidden">Eliminar</span></th></tr></thead>
     <tbody>{rows.map(row=>{
      const choice=choiceByKey.get(row.choiceKey),tariff=choice?.tariffs.find(t=>t.key===row.tariffKey),line=lineById.get(row.id);
      if(choice?.kind===PHONE_RECHARGE)return <tr key={row.id}>
       <th scope="row" className="sale-ticket-name">{RECHARGE_NAME}</th>
       <td colSpan={1+Number(showModeColumn)+Number(showPhysicalColumn)+Number(showDescriptionColumn)}>
        <label className="d-block">Importe de la recarga<input className="form-control form-control-sm" inputMode="decimal"
         value={row.value} disabled={busy} onChange={event=>update(row.id,{value:event.target.value})}/></label>
       </td>
       <td className="sale-ticket-subtotal">{line?money(line.amount):'—'}</td>
       <td><button type="button" className="sale-remove" aria-label={`Eliminar ${RECHARGE_NAME}`} disabled={busy}
        onClick={()=>{setRows(current=>current.filter(item=>item.id!==row.id));setError('');}}>×</button></td>
      </tr>;
      const service=tariff?.service,custom=service?.priceMode==='custom',amount=captureMode(row,choice,tariff)==='amount';
      const unit=unitLabel(captureUnit(tariff)),physical=showsPhysical(row,choice,tariff);
      const step=amount?'0.01':service?.loadPricing?.step??(wholeQuantity(tariff)||service?.unit==='carga'||service?.unit==='servicio'?'1':'0.000001');
      const physicalStep=wholeQuantity(tariff)?'1':'0.000001';
      const options=service&&!custom?laundryOptions(service):[];
      const laundryOption=options.find(option=>option.addons.length===row.addons.length&&option.addons.every(id=>row.addons.includes(id)));
      const title=row.displayName;
      return <tr key={row.id}>
       <th scope="row" className="sale-ticket-name"><span title={title}>{title}</span>
        {choice?.tariffs.length>1&&<select className="form-select form-select-sm" aria-label={`Tarifa de ${title}`} disabled={busy} value={row.tariffKey}
         onChange={event=>update(row.id,{tariffKey:event.target.value,physical:''})}>
         <option value="">Selecciona tarifa</option>{choice.tariffs.map(t=><option key={t.key} value={t.key}>{money(t.price)} / {captureUnit(t)}</option>)}
        </select>}
       </th>
       {showModeColumn&&<td>{service?options.length>1?<select className="form-select form-select-sm" aria-label={`Modalidad de ${title}`} disabled={busy}
        value={laundryOption?.key??''} onChange={event=>update(row.id,{addons:options.find(option=>option.key===event.target.value)?.addons??[]})}>
        {options.map(option=><option key={option.key} value={option.key}>{option.label}</option>)}
       </select>:null:allowsModeSelection(choice,tariff)&&<div className="sale-ticket-modes" role="group" aria-label={`Modo de ${title}`}>
        {[['quantity','Cantidad'],['amount','Monto']].map(([mode,label])=><label key={mode}>
         <input type="radio" name={`sale-mode-${row.id}`} checked={row.mode===mode} disabled={busy||mode==='amount'&&tariff.price===0}
          onChange={()=>update(row.id,{mode,value:'',physical:''})}/>{label}
        </label>)}
       </div>}</td>}
       <td><div className="sale-ticket-value">
        {amount&&<span aria-hidden="true">$</span>}
        <input type="number" className="form-control form-control-sm" min={step} step={step}
         inputMode={amount||step!=='1'?'decimal':'numeric'} disabled={busy||!tariff}
         aria-label={`${amount?'Importe':'Cantidad'} de ${title}`} value={row.value} onChange={event=>update(row.id,{value:event.target.value})}/>
        {!amount&&<span aria-hidden="true">{unit}</span>}
       </div></td>
       {showPhysicalColumn&&<td>{physical&&<div className="sale-ticket-value">
         <input type="number" className="form-control form-control-sm" min={physicalStep} step={physicalStep}
          inputMode={physicalStep==='1'?'numeric':'decimal'} disabled={busy}
          aria-label={`Cantidad física confirmada de ${title}`}
          value={row.physical||line?.webPhysicalQuantity?.quantity||''}
          onChange={event=>update(row.id,{physical:event.target.value})}/>
        <span aria-hidden="true">{unit}</span>
       </div>}</td>}
       {showDescriptionColumn&&<td>{custom&&<input className="form-control form-control-sm" aria-label={`Descripción de ${title}`} placeholder="Descripción" maxLength={200}
        value={row.description} disabled={busy} onChange={event=>update(row.id,{description:event.target.value})}/>}</td>}
       <td className="sale-ticket-subtotal">{line?money(line.amount):'—'}{line?.priceTier==='wholesale'&&<small className="sale-wholesale d-block">Mayoreo · {money(line.price)}/L</small>}</td>
       <td><button type="button" className="sale-remove" aria-label={`Eliminar ${title}`} disabled={busy}
        onClick={()=>{setRows(current=>current.filter(item=>item.id!==row.id));setError('');}}>×</button></td>
      </tr>;
     })}</tbody>
    </table>
   </div>}
   {(issue||paymentError||invalidMessage&&invalidMessage.row.value)&&<p role="alert" className="text-danger small mt-2 mb-0">{issue||paymentError||`${invalidMessage.row.displayName}: ${invalidMessage.message}`}</p>}
   <label className="sale-ticket-payment">Forma de pago<select className="form-select form-select-sm" value={payment} disabled={busy}
    onChange={event=>setPayment(event.target.value)}>{['Efectivo','Transferencia','Tarjeta'].map(method=><option key={method}>{method}</option>)}</select></label>
  </DialogContent>
  <DialogActions className="sale-modal-actions">
   <div className="sale-footer-total"><span>{policy?'Total a cobrar':'Total'}</span><WebMoneyBreakdown monetary={paymentPreview}/>
    <strong>{paymentError?'—':money(paymentPreview?paymentPreview.collectedCents/100:ticketTotal)}</strong></div>
   <Button disabled={busy} onClick={onClose}>Cancelar</Button>
   <Button variant="contained" disabled={!canSave} onClick={save}>{busy?'Registrando…':'Registrar venta'}</Button>
  </DialogActions>
 </Dialog>;
}
