const mo = require('motoko'), fs = require('node:fs'), z = require('node:zlib');
const { createHash } = require('node:crypto');
mo.loadPackage(require('motoko/packages/latest/core.json'));
mo.write('main.mo',fs.readFileSync('production/main.mo','utf8'));
const zipped = z.gzipSync(mo.wasm('main.mo','ic').wasm,{level:9});
const digest = createHash('sha256').update(zipped).digest('hex');
if (digest !== '3242ffd9d459e8059b7881b9975b1e13437120245323cf1a687a0ce9312971bd')
  throw Error('Unreviewed registration artifact');
if (mo.candid('main.mo') !== fs.readFileSync('production/business.did','utf8')) throw Error('Candid drift');
fs.writeFileSync(process.argv[2],zipped);
