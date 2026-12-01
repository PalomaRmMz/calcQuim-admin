import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadOperationalConfig } from '../src/config/operational.mjs';
import { migrate } from '../src/db/migrate.mjs';
import { createDatasetService } from '../src/services/dataset.mjs';
import { commerceChoices, historicalCommerceLine, makeCommerceLine } from '../../src/domain/commerce.mjs';
import { localDate } from '../../src/utils/salesUtils.js';

test('pares de guantes en compras, ventas, devolución, anulación y conteo PostgreSQL', async () => {
    const config = await loadOperationalConfig('calcquim_activation_test');
    const pool = new pg.Pool(config.database);
    const schema = 'calcquim_test_pairs_' + randomUUID().replaceAll('-', '').slice(0, 16);
    let created = false;
    try {
        assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, 'calcquim_activation_test');
        await migrate(pool, schema);
        created = true;
        const service = createDatasetService(pool, schema);
        const command = async (name, ...args) => {
            const { revision, generation } = await service.read();
            return service.command({ name, args, revision, generation, requestKey: randomUUID() });
        };
        await command('configurePurchaseInventory', { acknowledgeHistorical: true });
        await command('saveSupplier', { name: 'Proveedor QA', businessActivity: 'JARCERIA', active: true });
        const presentation = { id: randomUUID(), name: 'Par', unit: 'par', factor: 1, price: 19, integerOnly: true, active: true };
        const product = { name: 'Guantes de prueba', unit: 'pieza', active: true };
        const bundle = { product, presentations: [presentation], initialInventory: { quantity: '10', unit: 'pieza' } };
        await assert.rejects(command('saveHardwareProductBundle', { ...bundle, presentations: [{ ...presentation, unit: 'pieza' }] }));
        await assert.rejects(command('saveHardwareProductBundle', { ...bundle, presentations: [{ ...presentation, factor: 2 }] }));
        await command('saveHardwareProductBundle', bundle);
        const { data } = await service.read();
        const productId = data.products.find(p => p.name === product.name).id;
        const supplierId = data.procurement.suppliers[0].id;
        const stock = async () => (await service.inventory()).products.find(row => row.productId === productId).quantity;
        assert.equal(await stock(), '10');
        const choice = commerceChoices(data).find(c => c.refId === presentation.id);
        const tariff = choice.tariffs[0];
        const saleLine = makeCommerceLine(choice, tariff, 'quantity', '2', randomUUID());
        assert.throws(() => makeCommerceLine(choice, tariff, 'quantity', '1.5', randomUUID()));
        const oldLine = historicalCommerceLine({ ...saleLine, unit: 'pieza', presentationSnapshot: { ...saleLine.presentationSnapshot, unit: 'pieza' } }, '2');
        assert.equal(oldLine.unit, 'pieza');
        assert.equal(oldLine.baseQuantity, 2);
        const purchase = quantity => ({ supplierId, date: localDate(), items: [{ presentationId: presentation.id, quantity, totalAmount: 30 }] });
        await assert.rejects(command('savePresentationPurchase', purchase(1.5)));
        const bought = await command('savePresentationPurchase', purchase(3));
        assert.equal(bought.data.procurement.purchases[0].items[0].commercialPurchase.unit, 'par');
        assert.equal(await stock(), '13');
        const sold = await command('createCommercialSale', { commerceVersion: saleLine.commerceVersion, payment: 'Efectivo',
            items: [{ reference: saleLine.reference, tariffKey: saleLine.tariffKey, unit: 'par', price: 19, entryMode: 'quantity', value: '2' }] });
        const sale = sold.data.sales[0];
        assert.equal(sale.items[0].unit, 'par');
        assert.equal(await stock(), '11');
        await command('voidSale', sale.id, { inventoryReturn: 'returned', reason: 'Devolución de dos pares QA' });
        assert.equal(await stock(), '13');
        const registered = bought.data.procurement.purchases[0];
        await command('voidPurchase', registered.id, { confirmed: true, disposition: 'returned', reason: 'Devolución de tres pares QA' });
        assert.equal(await stock(), '10');
        const count = quantity => ({ productId, quantity, unit: 'pieza', reasonCode: 'physical_count' });
        await assert.rejects(command('inventoryCount', count('9.5')));
        await command('inventoryCount', count('9'));
        assert.equal(await stock(), '9');
    } finally {
        if (created) await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
        await pool.end();
    }
});
