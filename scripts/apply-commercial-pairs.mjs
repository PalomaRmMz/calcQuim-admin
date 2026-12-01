import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import pg from '../server/node_modules/pg/lib/index.js';
import { loadOperationalConfig } from '../server/src/config/operational.mjs';
import { migrate } from '../server/src/db/migrate.mjs';
import { readDataset } from '../server/src/repositories/dataset.mjs';
import { inventorySnapshot, readInventory } from '../server/src/repositories/inventory.mjs';
import { auditCalcQuim } from '../src/services/dataAudit.js';
import { isGlove } from '../src/services/productExportDomain.js';

const manifestPath = process.argv[2];
const mode = process.argv[3] ?? '--rehearsal';
assert.ok(manifestPath && ['--rehearsal', '--operational'].includes(mode));
const operational = mode === '--operational';
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
assert.ok(manifest.restorable && manifest.targetPort === 55441 && /^nexo_close_window_\d+$/.test(manifest.targetDatabase));
assert.equal(hash(await readFile(path.join(path.dirname(manifestPath), 'operational.private.dump'))), manifest.sha256);
const isolated = JSON.parse(await readFile('artifacts/cierre-operativo/local-paths.private.json', 'utf8'));
const recoveryConfig = JSON.parse(await readFile(path.join(isolated.privateDir, 'restore-target.private.json'), 'utf8'));
const config = operational ? (await loadOperationalConfig()).database : { ...recoveryConfig, database: manifest.targetDatabase };
assert.equal(config.host, '127.0.0.1');
assert.equal(config.port, operational ? 5432 : 55441);
if (operational) {
    assert.ok(process.argv.includes('--maintenance-drained'), 'Se requiere una ventana de mantenimiento con drenaje verificado');
    const apiPort = (await loadOperationalConfig()).port;
    await Promise.all([apiPort, 5173, 3016, 3099].map(port => new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1');
        socket.setTimeout(1500, () => socket.destroy(new Error(`Estado indeterminado del puerto ${port}`)));
        socket.once('connect', () => socket.destroy(new Error(`Servicio operativo activo en el puerto ${port}`)));
        socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve() : reject(error));
    })));
}
const pool = new pg.Pool({ ...config, max: 1 });
const db = await pool.connect();
try {
    await db.query('BEGIN');
    await db.query("SET LOCAL lock_timeout='5s'");
    await db.query('SET LOCAL search_path TO calcquim_operational,pg_catalog');
    assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, operational ? 'calcquim_operational' : manifest.targetDatabase);
    const tables = (await db.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename', ['calcquim_operational'])).rows.map(row => row.tablename);
    assert.deepEqual(tables, manifest.tables.map(table => table.table));
    for (const table of tables) assert.match(table, /^[a-z_]+$/);
    await db.query('LOCK TABLE ' + tables.map(table => `"${table}"`).join(', ') + ' IN SHARE ROW EXCLUSIVE MODE');
    async function fingerprint(table) {
        const rows = (await db.query(`SELECT row_to_json(t)::text AS row FROM "${table}" t ORDER BY row_to_json(t)::text COLLATE "C"`)).rows;
        return { table, count: rows.length, sha256: hash(rows.map(row => row.row).join('\n')) };
    }
    for (const expected of manifest.tables) assert.deepEqual(await fingerprint(expected.table), expected, `Respaldo desactualizado: ${expected.table}`);
    assert.equal((await db.query('SELECT max(version) AS version FROM schema_migrations')).rows[0].version, 18);
    const before = await readDataset(db, false, 'operational');
    const products = before.data.products.filter(isGlove);
    const ids = Array.from({length:9}, (_, index) => 108 + index);
    assert.deepEqual(products.map(product => Number(product.id)).sort((a,b) => a-b), ids);
    const candidates = before.data.procurement.presentations.filter(presentation => ids.includes(Number(presentation.productId)));
    assert.deepEqual(candidates.map(p => Number(p.productId)).sort((a,b) => a-b), ids);
    assert.ok(products.every(product => product.unit === 'pieza'));
    assert.ok(candidates.every(p => p.active === true && p.name === 'Par' && p.unit === 'pieza' && p.baseUnit === 'pieza' && Number(p.factor) === 1 && p.integerOnly === true));
    const stockBefore = inventorySnapshot(await readInventory(db, before.data), 3);
    await migrate(pool, 'calcquim_operational', 'up', {client: db});
    const update = await db.query(`UPDATE commercial_presentations SET unit='par', record=jsonb_set(record,'{unit}','"par"')
        WHERE id=ANY($1::text[]) AND unit='pieza' AND factor=1 AND record->>'unit'='pieza' RETURNING id`, [candidates.map(p => p.id)]);
    assert.equal(update.rowCount, ids.length);
    await db.query('UPDATE dataset_state SET revision=revision+1 WHERE singleton=true');
    const after = await readDataset(db, false, 'operational');
    const expected = structuredClone(before);
    expected.revision++;
    for (const p of expected.data.procurement.presentations) if (ids.includes(Number(p.productId))) p.unit = 'par';
    assert.deepEqual(after, expected);
    assert.deepEqual(inventorySnapshot(await readInventory(db, after.data), 3), stockBefore);
    for (const expectedTable of manifest.tables.filter(t => !['commercial_presentations','units','schema_migrations','dataset_state'].includes(t.table))) {
        assert.deepEqual(await fingerprint(expectedTable.table), expectedTable);
    }
    const remaining = auditCalcQuim(after.data);
    assert.ok(!remaining.some(issue => issue.entity === 'Product' && ids.includes(Number(issue.id))), 'Persisten avisos en guantes');
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
    await db.query('COMMIT');
    console.log(JSON.stringify({ mode, database: config.database, migrated: update.rowCount, stockIdentical: true, revision: after.revision, auditIssues: remaining.length }));
} catch (error) {
    await db.query('ROLLBACK');
    throw error;
} finally {
    db.release();
    await pool.end();
}
