const { readdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');

const modules = readdirSync(__dirname).filter(name => /\.(?:c?js|mjs)$/.test(name)).sort();
for (const name of modules) {
  const result = spawnSync(process.execPath, ['--check', `./${name}`], { cwd: __dirname, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(name);
}
