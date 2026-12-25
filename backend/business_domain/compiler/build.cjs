const mo = require('motoko'), fs = require('node:fs'), z = require('node:zlib');
const { createHash } = require('node:crypto');
mo.loadPackage(require('motoko/packages/latest/core.json'));
mo.write('main.mo',fs.readFileSync('main.mo','utf8'));
const zipped = z.gzipSync(mo.wasm('main.mo','ic').wasm,{level:9});
const digest = createHash('sha256').update(zipped).digest('hex');
if (digest !== 'ce29d3592616b4759ecb0dee69f7dbba7a11b18fd1f2001ab10d9573e8637da0')
  throw Error('Unreviewed registration artifact');
if (mo.candid('main.mo') !== fs.readFileSync('business.did','utf8')) throw Error('Candid drift');
fs.writeFileSync(process.argv[2],zipped);
