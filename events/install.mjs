import {constants} from 'node:fs';
import {access, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {defaultInstallRoot} from '../skills/notex-install/assets/agent/linux/install.mjs';
import {noLinks, privateDirectory, requireLinux} from '../skills/notex-install/assets/agent/linux/files.mjs';
import {hash} from '../tools/audit.mjs';

const source = dirname(fileURLToPath(import.meta.url));
const modules = ['cli.mjs', 'protocol.mjs', 'queue.mjs'];
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

async function existing(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function owned(path, bytes, mode) {
  const info = await existing(path);
  if (!info) return false;
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() ||
      (info.mode & 0o777) !== mode || !(await readFile(path)).equals(bytes)) {
    throw new Error('An existing file differs. Review it before updating: ' + path);
  }
  return true;
}

async function checkBin(bin) {
  await noLinks(bin);
  for (let path = bin; ; path = dirname(path)) {
    const info = await existing(path);
    if (info) {
      const sticky = info.uid === 0 && (info.mode & 0o1000);
      if (!info.isDirectory() || (info.uid !== process.getuid() && (path === bin || info.uid !== 0)) ||
          ((info.mode & 0o022) && !sticky)) throw new Error('Unsafe command directory: ' + path);
    }
    if (path === dirname(path)) break;
  }
}

export async function installEvents({
  root = process.env.NOTEX_INSTALL_ROOT || defaultInstallRoot(),
  bin = join(homedir(), '.local/bin'), search = process.env.PATH ?? ''
} = {}) {
  requireLinux();
  if (!isAbsolute(root) || !isAbsolute(bin) || bin.includes(':')) throw new Error('Use absolute installation paths.');
  root = resolve(root);
  await privateDirectory(root);
  const runtime = join(root, 'agent/local.mjs');
  await noLinks(runtime);
  if (!(await existing(runtime))?.isFile()) throw new Error('Install the Linux Notex agent first.');
  const destination = join(root, 'events'), command = join(bin, 'notex');
  await checkBin(bin);
  const dirs = new Set(search.split(':').map(p => resolve(p)));
  for (const dir of dirs) {
    const other = join(dir, 'notex');
    if (other === command) continue;
    try { await access(other, constants.X_OK); }
    catch (error) { if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) continue; throw error; }
    throw new Error('A different notex command exists on PATH: ' + other);
  }

  // Use the install-time Node and agent even when a virtual environment changes PATH.
  const launcher = Buffer.from([
    '#!/bin/sh', 'umask 077', 'export NOTEX_INSTALL_ROOT=' + quote(root),
    'exec ' + quote(process.execPath) + ' ' + quote(join(destination, 'cli.mjs')) + ' "$@"', ''
  ].join('\n'));
  const installed = await owned(command, launcher, 0o700);
  const release = JSON.parse(await readFile(join(source, '../release-files.json'), 'utf8'));
  const contents = new Map();
  for (const name of modules) {
    const bytes = await readFile(await noLinks(join(source, name)));
    if (hash(bytes) !== release.files.find(f => f.path === 'events/' + name)?.sha256) {
      throw new Error('Unexpected event module. Check the release with node tools/audit.mjs.');
    }
    contents.set(name, bytes);
  }
  if (await existing(destination)) {
    await privateDirectory(destination);
    if ((await readdir(destination)).length !== modules.length) throw new Error('Unexpected files in ' + destination);
    for (const [name, bytes] of contents) {
      if (!await owned(join(destination, name), bytes, 0o600)) throw new Error('Incomplete previous installation.');
    }
  } else {
    const stage = await mkdtemp(join(root, '.events-stage-'));
    try {
      for (const [name, bytes] of contents) await writeFile(join(stage, name), bytes, {flag:'wx', mode:0o600});
      await rename(stage, destination);
    } finally {
      await rm(stage, {force:true, recursive:true});
    }
  }
  if (!installed) {
    await mkdir(bin, {recursive:true, mode:0o700});
    await checkBin(bin);
    await writeFile(command, launcher, {flag:'wx', mode:0o700});
  }
  return {command, pathReady:dirs.has(bin), installRoot:root, reused:installed};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--install-root')) {
      throw new Error('Usage: node events/install.mjs [--install-root /absolute/path]');
    }
    console.log(JSON.stringify(await installEvents({root:args[1]})));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
