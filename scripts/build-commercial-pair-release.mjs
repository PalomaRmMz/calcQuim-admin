import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { sealRelease, selectedRelease, verifyRelease } from './prepared-release.mjs';

const root = process.cwd();
const baseline = await selectedRelease(root);
assert.equal(baseline?.version, 'nexo-20261128-correccion-saldo');
const version = 'nexo-20261201-pares-y-exportacion-r2';
const output = path.join(root, 'artifacts', 'web-releases', version);
await mkdir(output);
for (const name of ['src', 'public', 'index.html', 'package.json', 'package-lock.json',
    'server/src', 'server/migrations', 'server/node_modules', 'server/package.json', 'server/package-lock.json']) {
    await cp(path.join(baseline.directory, name), path.join(output, name), { recursive: true });
}
for (const name of [
    'server/migrations/019_commercial_pair.up.sql', 'server/migrations/019_commercial_pair.down.sql',
    'server/src/services/commerce.mjs', 'src/components/ExportExcelButton.jsx', 'src/components/QuickHardwareCreate.jsx',
    'src/domain/hardwareCreation.mjs', 'src/pages/ProductsPage.jsx', 'src/pages/HardwareProductsPage.jsx',
    'src/services/dataAudit.js', 'src/services/dataExport.js', 'src/services/excelExport.js', 'src/services/exportSnapshot.js',
    'src/services/productExportDomain.js', 'src/utils/units.js',
]) await cp(path.join(root, name), path.join(output, name));

const source = name => readFile(path.join(root, name), 'utf8');
function part(text, beginning, end) {
    const first = text.indexOf(beginning);
    const last = text.indexOf(end, first + beginning.length);
    assert.ok(first !== -1 && last > first);
    return text.slice(first, last);
}
async function edit(name, transform) {
    const file = path.join(output, name);
    const before = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
    const after = transform(before);
    assert.notEqual(after, before, `Cambio esperado ausente: ${name}`);
    await writeFile(file, after);
}
const domain = await source('src/domain/commerce.mjs');
await edit('src/domain/commerce.mjs', text => text
    .replace('export const COMMERCE_VERSION', "import {hardwarePresentationUnits,isGloveName} from './hardwareCreation.mjs';\nexport const COMMERCE_VERSION")
    .replace(part(text, 'export function validatePresentation', 'export function validateService'), part(domain, 'export function validatePresentation', 'export function validateService'))
    .replace('if((p?.integerOnly||s?', "if((p?.integerOnly||p?.unit==='par'||s?"));
await edit('server/src/services/inventory.mjs', text => text
    .replace('// An exact monetary conversion', "import { isGlove } from '../../../src/services/productExportDomain.js';\n// An exact monetary conversion")
    .replace('scaled=inventoryDecimal(value);', "scaled=inventoryDecimal(value);\n  if(isGlove(product)&&scaled%1000000n!==0n)fail('La cantidad de guantes debe expresarse en pares enteros.');")
    .replace('    if(inventoryDecimal(next)<0n', "    if(isGlove(product)&&inventoryDecimal(next)%1000000n!==0n)fail('La cantidad de guantes debe expresarse en pares enteros.');\n    if(inventoryDecimal(next)<0n"));
const dataset = await source('server/src/services/dataset.mjs');
await edit('server/src/services/dataset.mjs', text => text.replace('    inventoryOperationStatus:', part(dataset, '    exportSnapshot:', '    inventoryOperationStatus:') + '    inventoryOperationStatus:'));
await edit('server/src/routes/data.mjs', text => text.replace("  r.get('/dataset',read);", "  r.get('/dataset',read);\n  r.get('/reports/export-snapshot',async(_req,res)=>res.json(await service.exportSnapshot()));"));
const app = await source('src/PostgresApplication.jsx');
await edit('src/PostgresApplication.jsx', text => text.replace(part(text, '    const exportSnapshot=', '    const catalog='), part(app, '    const exportSnapshot=', '    const catalog=')));
const api = await source('src/services/apiClient.js');
await edit('src/services/apiClient.js', text => text.replace('        async read() {',
    part(api, '        async readExportSnapshot()', '        async command(') + '        async read() {'));
await build({ root: output, configFile: false, plugins: [react()], define: { 'import.meta.env.CALCQUIM_OPERATIONAL': 'true' } });
await sealRelease(output, version);
const release = await verifyRelease(root, version);
console.log(JSON.stringify({ version: release.version, digest: release.digest, selected: false }));
