// Packs the VS Code extension into one file:  node editor/vsix.js drift-vscode.vsix
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const dir = path.join(__dirname, 'drift-vscode'), out = process.argv[2] ?? 'drift-vscode.vsix', P = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
const x = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const files = new Map();
const put = (name, data) => files.set(name, Buffer.from(data));
put('[Content_Types].xml', '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="txt" ContentType="text/plain"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>');
put('extension.vsixmanifest', `<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="${P.name}" Version="${P.version}" Publisher="${P.publisher}"/><DisplayName>${x(P.displayName)}</DisplayName><Description xml:space="preserve">${x(P.description)}</Description><Categories>Programming Languages</Categories><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${P.engines.vscode}"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>`);
for (const f of ['package.json', 'language.json', 'extension.js', 'worker.js', 'words.js', 'syntaxes/drift.json']) put(`extension/${f}`, fs.readFileSync(path.join(dir, f)));
put('extension/driftc.js', fs.readFileSync(path.join(__dirname, '..', 'driftc.js'))); // the compiler itself finds the mistakes
put('extension/LICENSE.txt', fs.readFileSync(path.join(__dirname, '..', 'LICENSE')));
// A zip file, written by hand so nothing needs installing
const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? n >>> 1 ^ 0xedb88320 : n >>> 1; return n >>> 0; });
const crc = b => { let c = ~0; for (const v of b) c = TABLE[(c ^ v) & 255] ^ c >>> 8; return ~c >>> 0; };
const body = [], index = []; let at = 0;
for (const [name, data] of files) {
  const n = Buffer.from(name), z = zlib.deflateRawSync(data, { level: 9 }), h = Buffer.alloc(30), c = Buffer.alloc(46);
  h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt16LE(33, 12); h.writeUInt32LE(crc(data), 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
  c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
  body.push(h, n, z); index.push(c, n); at += 30 + n.length + z.length;
}
const size = index.reduce((a, b) => a + b.length, 0), end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
fs.writeFileSync(out, Buffer.concat([...body, ...index, end]));
console.log(`${out}: ${files.size} files, version ${P.version}`);
