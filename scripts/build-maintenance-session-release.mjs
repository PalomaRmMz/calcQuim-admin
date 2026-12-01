import assert from 'node:assert/strict';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { sealRelease, verifyRelease } from './prepared-release.mjs';

const root = process.cwd();
const baseline = await verifyRelease(root, 'nexo-20261201-pares-y-exportacion-r2');
assert.equal(baseline.digest, '8fd0ffcb1905f4d5374a55042596d1702b5237509a10c47dbe94040ebad2f610');
const version = 'nexo-20261201-pares-y-sesiones-r4';
const output = path.join(root, 'artifacts', 'web-releases', version);
await mkdir(output);
for (const name of ['src', 'public', 'index.html', 'package.json', 'package-lock.json',
    'server/src', 'server/migrations', 'server/node_modules', 'server/package.json', 'server/package-lock.json']) {
    await cp(path.join(baseline.directory, name), path.join(output, name), { recursive: true });
}
for (const name of ['src/components/MaintenanceNotice.jsx', 'server/src/services/maintenance.mjs']) {
    await cp(path.join(root, name), path.join(output, name));
}
await build({ root: output, configFile: false, plugins: [react()], define: { 'import.meta.env.CALCQUIM_OPERATIONAL': 'true' } });
await sealRelease(output, version);
const release = await verifyRelease(root, version);
console.log(JSON.stringify({ version: release.version, digest: release.digest, selected: false }));
