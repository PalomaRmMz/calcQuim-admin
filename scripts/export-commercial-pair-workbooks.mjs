import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from '../server/node_modules/pg/lib/index.js';
import { unzipSync, strFromU8 } from 'fflate';
import { loadOperationalConfig } from '../server/src/config/operational.mjs';
import { createDatasetService } from '../server/src/services/dataset.mjs';
import { buildCommercialExportData, buildFullBackupExportData } from '../src/services/dataExport.js';
import { generateWorkbookBlob, exportFileName } from '../src/services/excelExport.js';
import { auditCalcQuim } from '../src/services/dataAudit.js';
import { isGlove } from '../src/services/productExportDomain.js';

const [mode, destination] = process.argv.slice(2);
assert.ok(destination && ['--rehearsal', '--operational'].includes(mode));
const poolConfig = (await loadOperationalConfig()).database;
let sourceConfig = poolConfig;
if (mode === '--rehearsal') {
    const metadata = JSON.parse(await readFile('artifacts/cierre-operativo/window-backup.private.json', 'utf8'));
    assert.ok(metadata.restorable && metadata.targetPort === 55441 && /^nexo_close_window_\d+$/.test(metadata.targetDatabase));
    const { privateDir } = JSON.parse(await readFile('artifacts/cierre-operativo/local-paths.private.json', 'utf8'));
    sourceConfig = { ...JSON.parse(await readFile(path.join(privateDir, 'restore-target.private.json'), 'utf8')), database: metadata.targetDatabase };
    assert.equal(sourceConfig.port, 55441);
}
const pool = new pg.Pool(sourceConfig);
try {
    const result = await createDatasetService(pool, 'calcquim_operational', 'operational').exportSnapshot();
    const snapshot = { ...result.data, inventory: result.inventory, capturedAt: new Date(), metadata: [
        { key: 'Origen', origin: mode === '--operational' ? 'PostgreSQL operativo' : 'Copia verificada de PostgreSQL operativo · ensayo', value: result.revision },
    ] };
    const gloves = snapshot.products.filter(isGlove);
    assert.equal(gloves.length, 9);
    assert.ok(gloves.every(product => snapshot.procurement.presentations.some(p => p.productId === product.id && p.active && p.unit === 'par')));
    const audit = auditCalcQuim(snapshot);
    const books = [buildFullBackupExportData(snapshot), buildCommercialExportData(snapshot)];
    assert.equal(books[0].issueCount, audit.length);
    const commercial = books[1].sheets[0];
    assert.equal(books[1].sheets.length, 1);
    assert.ok(commercial.rows.some(row => row.name === 'Base P/Pinol Blanco' && row.price === 130));
    assert.equal(commercial.rows.filter(row => gloves.some(product => product.name === row.name) && row.unit === 'par').length, 9);
    assert.ok(commercial.rows.every(row => row.available === 'Sí'));
    assert.ok(commercial.columns.every(column => !/cost|proveedor|margen|id producto/i.test(column.label)));
    await mkdir(destination, { recursive: true });
    for (const book of books) {
        const stage = mode === '--rehearsal' ? '_Ensayo' : '';
        const file = path.resolve(destination, exportFileName(book).replace(/\.xlsx$/, stage + '.xlsx'));
        const bytes = new Uint8Array(await (await generateWorkbookBlob(book)).arrayBuffer());
        const parts = unzipSync(bytes);
        const names = strFromU8(parts['xl/workbook.xml']);
        assert.match(names, /CATÁLOGO COMERCIAL/);
        assert.ok(book.sheets.every((_, i) => strFromU8(parts[`xl/worksheets/sheet${i+1}.xml`]).includes('<autoFilter')));
        await writeFile(file, bytes, { flag: 'wx' });
        assert.deepEqual(new Uint8Array(await readFile(file)), bytes);
        console.log(JSON.stringify({ file, sheets: book.sheets.length, issues: book.issueCount, commercialRows: commercial.rows.length, products: snapshot.products.length }));
    }
} finally {
    await pool.end();
}
