import {productActivity} from './activityScope.mjs';
import {isRecharge} from './phoneRecharge.mjs';

export const WHOLESALE_VERSION = 'admin-sales-wholesale-v2';
export const AMOUNT_POLICIES = ['wholesale-threshold', 'normal-threshold', 'require-liters'];
export const wholesaleSettings = data => data?.wholesalePricing ?? data?.procurement?.wholesalePricing ?? null;
export const wholesaleEnabled = data => wholesaleSettings(data)?.version === WHOLESALE_VERSION;

function scaled(value, decimals, label) {
    const text = String(value ?? '').trim().replace(',', '.');
    if (!new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`).test(text)) throw new Error(`${label}: valor inválido o demasiados decimales.`);
    const [whole, fraction = ''] = text.split('.');
    const result = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0'));
    if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label}: valor fuera de rango.`);
    return result;
}
const number = value => { if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Importe fuera de rango.'); return Number(value); };
const round = (value, divisor) => (value + divisor / 2n) / divisor;
export function validWholesalePrice(value, normalPrice) {
    if (value == null || value === '') return null;
    const cents = scaled(value, 2, 'Precio de mayoreo');
    const normal = scaled(normalPrice, 2, 'Precio normal');
    if (cents <= 0n || cents > normal) throw new Error('El precio de mayoreo debe ser positivo y no superar el precio normal.');
    return Number(cents) / 100;
}
export function productRates(product, groups) {
    const group = groups.find(g => String(g.id) === String(product?.priceGroupId));
    // Individual and group are currently exclusive in persistence. An explicit
    // individual price always owns both rates; never inherit half a tariff.
    const individual = product?.price != null;
    const source = individual ? product : group;
    const normalPrice = source?.active === false && !individual ? null : source?.price;
    return { normalPrice: normalPrice == null ? null : Number(normalPrice), wholesalePrice: source?.wholesalePrice ?? null, priceSource: individual ? 'individual' : 'group', priceSourceId: individual ? product?.id : group?.id };
}

export function calculateWholesaleItem(item, context = {}) {
    const normalPrice = item.normalPrice ?? item.price;
    const normal = scaled(normalPrice, 2, 'Precio normal');
    const configured = validWholesalePrice(item.wholesalePrice, normalPrice);
    const wholesale = configured == null ? null : scaled(configured, 2, 'Precio de mayoreo');
    const liters = context.liters ?? isLiter(item.unit);
    const policy = item.amountPolicy || 'require-liters';
    if (!AMOUNT_POLICIES.includes(policy)) throw new Error('Política de captura por importe pendiente de configuración.');
    const raw = item.entryMode === 'amount' ? item.requestedAmount : item.quantity;
    if (raw === '' || raw == null) return { ...item, price: Number(normal) / 100, quantity: 0, amount: 0, subtotal: 0, discount: 0, discountRate: 0, priceTier: 'normal', pricingVersion: WHOLESALE_VERSION };
    let chosen = normal, tier = 'normal', quantity, amountCents, numerator, denominator;
    if (item.entryMode === 'amount') {
        const cents = scaled(raw, 2, 'Importe');
        if (normal === 0n || cents <= 0n) throw new Error('El importe y la tarifa deben ser positivos.');
        if (context.tier) { if(context.tier === 'wholesale') {chosen=wholesale;tier='wholesale';} } else if (liters && wholesale != null) {
            const normalValid = cents < 10n * normal;
            const wholesaleValid = cents >= 10n * wholesale;
            if (normalValid && wholesaleValid && policy === 'require-liters') throw new Error('Importe ambiguo entre tarifa normal y mayoreo. Captura los litros para confirmar.');
            if (wholesaleValid && (!normalValid || policy === 'wholesale-threshold')) { chosen = wholesale; tier = 'wholesale'; }
        }
        quantity = Number(cents) / Number(chosen);
        numerator = String(cents); denominator = String(chosen);
        amountCents = cents; // The captured amount is authoritative, never recomputed.
    } else {
        const micro = scaled(raw, 6, 'Cantidad');
        if (micro <= 0n) throw new Error('La cantidad debe ser positiva.');
        if (liters && (context.tier ? context.tier === 'wholesale' : micro >= 10000000n) && wholesale != null) { chosen = wholesale; tier = 'wholesale'; }
        quantity = Number(micro) / 1000000;
        amountCents = round(micro * chosen, 1000000n);
        numerator = String(micro); denominator = '1000000';
    }
    const warning = liters && wholesale == null && (context.groupQualifies || (item.entryMode === 'amount' ? BigInt(numerator) >= 10n * normal : quantity >= 10))
        ? 'Sin tarifa de mayoreo configurada: se conserva el precio normal.' : '';
    return { ...item, pricingVersion: WHOLESALE_VERSION, normalPrice: Number(normal) / 100, wholesalePrice: configured, price: Number(chosen) / 100, priceTier: tier, amountPolicy: policy, wholesaleThreshold: 10,
        quantity, quantityNumerator: numerator, quantityDenominator: denominator, quantityApproximate: item.entryMode === 'amount', capturedValue: String(raw), amount: number(amountCents) / 100,
        subtotal: number(amountCents) / 100, discount: 0, discountRate: 0, pricingWarning: warning };
}

export const WEB_WHOLESALE_AGGREGATION = 'cleaning-line-or-rates-v1';

export function webWholesaleFields(product) {
    return {
        aggregationVersion: WEB_WHOLESALE_AGGREGATION,
        wholesaleEligible: Boolean(product && productActivity(product) === 'LIMPIEZA' && !product.inventorySupplyId),
        wholesaleLineId: product?.lineId ?? null,
    };
}

const isLiter = unit => ['litro', 'litros', 'l'].includes(String(unit).trim().toLowerCase());
const gcd = (a,b) => b ? gcd(b,a%b) : a;
const add = ([an,ad],[bn,bd]) => {
    const n=an*bd+bn*ad,d=ad*bd,g=gcd(n,d);
    return [n/g,d/g];
};
const zero = [0n,1n];
const reachesThreshold = ([n,d]) => n >= 10n*d;

function calculateWebWholesale(rows) {
    if(!rows.length)return [];
    const buckets=new Map();
    const volumes=rows.map(({item},index)=>{
        const price=item.normalPrice??item.price;
        const normal=scaled(price,2,'Precio normal');
        const configured=validWholesalePrice(item.wholesalePrice,price);
        const wholesale=configured==null?null:scaled(configured,2,'Precio de mayoreo');
        const eligible=item.wholesaleEligible===true&&isLiter(item.unit)&&!item.commerceVersion&&!isRecharge(item);
        const membership=[];
        if(eligible){
            if(item.wholesaleLineId!=null)membership.push('line:'+item.wholesaleLineId);
            if(wholesale!=null)membership.push('rates:'+normal+':'+wholesale);
            if(!membership.length)membership.push('row:'+index);
        }
        for(const key of membership){
            if(!buckets.has(key))buckets.set(key,[]);
            buckets.get(key).push(index);
        }
        const amount=item.entryMode==='amount';
        const raw=amount?item.requestedAmount:item.quantity;
        if(!eligible||raw==null||raw==='')return {membership,regular:zero,discounted:zero,canDiscount:false,amount,hasValue:false};
        if(!amount){
            const volume=[scaled(raw,6,'Cantidad'),1000000n];
            return {membership,regular:volume,discounted:volume,canDiscount:wholesale!=null,amount,hasValue:true};
        }
        const cents=scaled(raw,2,'Importe');
        if(normal<=0n||cents<=0n)throw Error('El importe y la tarifa deben ser positivos.');
        let regular=[cents,normal],discounted=[cents,wholesale??normal],confirmed=null;
        if(item.confirmedQuantity!=null&&item.confirmedQuantity!==''){
            const micro=scaled(item.confirmedQuantity,6,'Cantidad física confirmada');
            if(micro<=0n)throw Error('Confirma una cantidad física positiva.');
            confirmed={normal:cents*1000000n===micro*normal,wholesale:wholesale!=null&&cents*1000000n===micro*wholesale};
            regular=discounted=[micro,1000000n];
        }
        return {membership,regular,discounted,canDiscount:wholesale!=null,amount,confirmed,hasValue:true};
    });

    const totalsFor=tiers=>new Map([...buckets].map(([key,members])=>[key,members.reduce(
        (sum,index)=>add(sum,tiers[index]?volumes[index].discounted:volumes[index].regular),zero)]));
    const qualifies=(row,totals)=>row.membership.some(key=>reachesThreshold(totals.get(key)));
    // Propagate threshold eligibility from each bound. Volume only increases
    // with wholesale, so each row can switch once in either direction.
    function bound(start){
        let tiers=volumes.map(row=>row.canDiscount&&start);
        for(;;){
            const totals=totalsFor(tiers);
            const next=volumes.map(row=>row.canDiscount&&qualifies(row,totals));
            if(next.every((tier,index)=>tier===tiers[index]))return tiers;
            tiers=next;
        }
    }
    const low=bound(false),high=bound(true);
    const valid = tiers => volumes.every((row,index)=>!row.confirmed||row.confirmed[tiers[index]?'wholesale':'normal']);
    const lowValid=valid(low),highValid=valid(high);
    if(!lowValid&&!highValid)throw Error('La cantidad física confirmada no coincide con el importe, la tarifa y los litros acumulados.');
    let tiers=lowValid?low:high;
    if(lowValid&&highValid){
        const decisions=volumes.flatMap((row,index)=>{
            if(!row.amount||row.confirmed||low[index]===high[index])return [];
            const mixed=row.membership.some(key=>buckets.get(key).some(n=>!volumes[n].amount&&volumes[n].hasValue));
            const policy=rows[index].item.amountPolicy||'require-liters';
            if(mixed||policy==='require-liters')throw Error('Importe ambiguo entre menudeo y mayoreo. Confirma los litros de los renglones por monto.');
            return [policy];
        });
        if(new Set(decisions).size>1)throw Error('Importe ambiguo. Confirma los litros de los renglones por monto.');
        if(decisions.includes('wholesale-threshold'))tiers=high;
    }
    const totals=totalsFor(tiers);
    return rows.map(({item,index},n)=>{
        const row=volumes[n],tier=tiers[n]?'wholesale':'normal';
        return {index,item:calculateWholesaleItem(item,{tier,groupQualifies:qualifies(row,totals),liters:row.membership.length>0})};
    });
}

// Keep the original price-source rule for Android and historical snapshots.
export function calculateWholesaleItems(items) {
    const buckets = new Map(), result = [...items], webRows=[];
    items.forEach((item,index)=>{
        if(item.pricingVersion !== WHOLESALE_VERSION) return;
        if(item.aggregationVersion===WEB_WHOLESALE_AGGREGATION){webRows.push({item,index});return;}
        const liters=['litro','litros','l'].includes(String(item.unit).trim().toLowerCase());
        const source=item.priceSourceId ?? (item.priceSource==='individual' ? item.productId ?? item.reference?.id : null);
        const key=liters && source!=null ? item.priceSource+':'+source : 'row:'+index;
        if(!buckets.has(key))buckets.set(key,[]);
        buckets.get(key).push({item,index});
    });
    for(const {index,item} of calculateWebWholesale(webRows))result[index]=item;
    for(const rows of buckets.values()) {
        const first=rows[0].item,normal=scaled(first.normalPrice??first.price,2,'Precio normal');
        const configured=validWholesalePrice(first.wholesalePrice,first.normalPrice??first.price);
        const wholesale=configured==null?null:scaled(configured,2,'Precio de mayoreo');
        const liters=['litro','litros','l'].includes(String(first.unit).trim().toLowerCase());
        let fixed=[0n,1n],normalTotal=[0n,1n],wholesaleTotal=[0n,1n],amountCount=0,normalConfirmed=true,wholesaleConfirmed=true;
        for(const{item}of rows){
            if(scaled(item.normalPrice??item.price,2,'Precio normal')!==normal || validWholesalePrice(item.wholesalePrice,item.normalPrice??item.price)!==configured)throw new Error('El grupo oficial contiene tarifas incompatibles; recarga el catálogo.');
            const raw=item.entryMode==='amount'?item.requestedAmount:item.quantity;
            if(raw==null||raw==='')continue;
            if(item.entryMode==='amount'){
                const cents=scaled(raw,2,'Importe');if(normal<=0n)throw new Error('El precio debe ser positivo.');
                normalTotal=add(normalTotal,[cents,normal]);wholesaleTotal=add(wholesaleTotal,[cents,wholesale??normal]);amountCount++;
                if(item.confirmedQuantity!=null&&item.confirmedQuantity!==''){
                    const physical=scaled(item.confirmedQuantity,6,'Cantidad física confirmada');
                    if(physical<=0n)throw new Error('Confirma una cantidad física positiva.');
                    normalConfirmed=normalConfirmed&&cents*1000000n===physical*normal;
                    wholesaleConfirmed=wholesaleConfirmed&&wholesale!=null&&cents*1000000n===physical*wholesale;
                }
            }else fixed=add(fixed,[scaled(raw,6,'Cantidad'),1000000n]);
        }
        normalTotal=add(normalTotal,fixed);wholesaleTotal=add(wholesaleTotal,fixed);
        const normalValid=(!liters||wholesale==null||normalTotal[0]<10n*normalTotal[1])&&normalConfirmed,wholesaleValid=liters&&wholesale!=null&&wholesaleTotal[0]>=10n*wholesaleTotal[1]&&wholesaleConfirmed;
        if(!normalValid&&!wholesaleValid)throw new Error('La cantidad física confirmada no coincide con el importe, tarifa y total del grupo. El importe capturado se conserva.');
        let tier='normal';
        if(liters&&wholesale!=null&&wholesaleValid){
            // The owner already chose wholesale priority for pure amount capture.
            // A mixed sale with two fixed points requires liters, never iteration.
            if(normalValid&&amountCount&&fixed[0]>0n)throw new Error('Captura mixta ambigua: ambas tarifas cumplen con distintas cantidades del grupo. Confirma los litros de los renglones por pesos.');
            if(!normalValid||first.amountPolicy==='wholesale-threshold')tier='wholesale';
            else if(first.amountPolicy==='require-liters')throw new Error('Importe ambiguo: confirma los litros.');
        }
        const total=tier==='wholesale'?wholesaleTotal:normalTotal;
        for(const{item,index}of rows)result[index]={...calculateWholesaleItem(item,{tier,groupQualifies:normalTotal[0]>=10n*normalTotal[1]}),aggregationVersion:'official-price-group-v1',aggregateQuantityNumerator:String(total[0]),aggregateQuantityDenominator:String(total[1])};
    }
    return result;
}
