import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePresentationStock} from '../src/repositories/presentationInventory.mjs';
import {independentFormatGroups} from '../../src/domain/independentPieceStock.mjs';

test('the configured independent piece formats coexist with tracked packages', async () => {
 const [first,second]=independentFormatGroups[0];
 const stock=[
  {presentationId:first,productId:'1',factor:'1'},
  {presentationId:second,productId:'1',factor:'1'},
  {presentationId:'package',productId:'2',factor:'50'},
 ];
 const client={query:async sql=>({rows:sql.includes('to_regclass')?[{ok:true}]:stock})};
 const format=(id,productId,unit,factor)=>({id,productId,unit,baseUnit:'pieza',factor,integerOnly:true,active:true});
 const data={
  products:[{id:1,activity:'JARCERIA',unit:'pieza'}],
  procurement:{presentations:[format(first,1,'pieza',1),format(second,1,'pieza',1),format('package',2,'paquete',50)]},
 };
 await validatePresentationStock(client,data);
 data.procurement.presentations[1].active=false;
 await assert.rejects(validatePresentationStock(client,data),{code:'PRESENTATION_INVENTORY'});
 data.procurement.presentations[1].active=true;
 stock[2].factor='1';
 await assert.rejects(validatePresentationStock(client,data),{code:'PRESENTATION_INVENTORY'});
});
