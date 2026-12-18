const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const htmlPath = path.resolve(process.cwd(), 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
let checked = 0;
const failures = [];

for (let i = 0; i < scriptTags.length; i++) {
  const [, attributes, source] = scriptTags[i];
  if (/\bsrc\s*=/i.test(attributes) || !source.trim()) continue;

  const isModule = /\btype\s*=\s*["']module["']/i.test(attributes);
  const extension = isModule ? 'mjs' : 'js';
  const tempPath = path.join(os.tmpdir(), 'patrimonio-inline-' + i + '.' + extension);

  fs.writeFileSync(tempPath, source, 'utf8');
  const result = spawnSync(process.execPath, ['--check', tempPath], { encoding: 'utf8' });
  fs.rmSync(tempPath, { force: true });
  checked++;

  if (result.status !== 0) {
    failures.push('Script inline ' + (i + 1) + ':\n' + (result.stderr || result.stdout));
  }
}

if (checked === 0) {
  console.error('Nenhum script inline foi encontrado em index.html.');
  process.exit(1);
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log('Sintaxe válida em ' + checked + ' script(s) inline de index.html.');
