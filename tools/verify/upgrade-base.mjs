import { fileURLToPath } from 'node:url';

export function selectUpgradeBase(baseSha) {
  if (!baseSha) {
    throw new Error('an upgrade needs the PR base sha');
  }
  return baseSha;
}

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (flag !== '--base-sha' || argv[index + 1] === undefined) {
      throw new Error('usage: upgrade-base.mjs --base-sha <sha>');
    }
    options.baseSha = argv[index + 1];
  }
  return options;
}

function main(argv) {
  try {
    const { baseSha } = parseOptions(argv);
    process.stdout.write(`${selectUpgradeBase(baseSha)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`upgrade-base: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
