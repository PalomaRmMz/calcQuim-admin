import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {sealRelease, verifyRelease} from './prepared-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = await verifyRelease(root, 'nexo-20261127-reportes-integracion-operativa');
const version = process.argv[2];
if (!/^nexo-[a-z0-9-]+$/.test(version ?? '')) throw Error('Indica una versión nueva para la entrega.');
const output = path.join(root, 'artifacts', 'web-releases', version);
await mkdir(output);
for (const name of ['src', 'public', 'index.html', 'package.json', 'package-lock.json',
    'server/src', 'server/migrations', 'server/node_modules', 'server/package.json', 'server/package-lock.json']) {
    await cp(path.join(baseline.directory, name), path.join(output, name), {recursive: true});
}

const domain = 'src/domain/operationsReport.mjs';
await cp(path.join(root, domain), path.join(output, domain));
const component = 'src/components/OperationsReport.jsx';
const deployed = await readFile(path.join(output, component), 'utf8');
const local = await readFile(path.join(root, component), 'utf8');
const componentSlice = (code, start, end) => {
    const first = code.indexOf(start), last = code.indexOf(end, first + start.length);
    if (first < 0 || last < first) throw Error('La estructura de Reportes cambió.');
    return code.slice(first, last);
};
let integrated = deployed;
for (const [start, end] of [
    ['<option value="margin">', '<option value="rotation">'],
    [" {section==='margin'", " {section==='rotation'"],
    [" {section==='suppliers'", ' <details'],
]) {
    integrated = integrated.replace(componentSlice(deployed, start, end), componentSlice(local, start, end));
}
await writeFile(path.join(output, component), integrated);
await build({root: output, configFile: false, plugins: [react()], define: {'import.meta.env.CALCQUIM_OPERATIONAL': 'true'}});
await sealRelease(output, version);
await verifyRelease(root, version);
console.log(version);
