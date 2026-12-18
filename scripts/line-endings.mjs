#!/usr/bin/env node
// Finds tracked files whose working copy has Windows (CRLF) line endings while
// the committed copy uses Unix (LF) ones, and with `--fix` converts them back.
//
// The repository is LF throughout (`.gitattributes`). A Windows editor can
// still save CRLF, and git hides that difference, so `git status` looks clean
// while Bash fails on the first line of a script with a cryptic
// "set: pipefail: invalid option name". Only line endings change: `--fix`
// removes the carriage return before each newline and nothing else, so
// uncommitted edits in those files are kept.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const fix = process.argv.includes('--fix');

// One NUL-terminated entry per file: "i/<index> w/<worktree> attr/<attrs>\t<path>".
const affected = execFileSync('git', ['ls-files', '--eol', '-z'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean)
  .map((entry) => {
    const tab = entry.indexOf('\t');
    const [index, worktree] = entry.slice(0, tab).trim().split(/\s+/);
    return { index, worktree, path: entry.slice(tab + 1) };
  })
  .filter(
    ({ index, worktree }) =>
      index !== 'i/crlf' &&
      index !== 'i/mixed' &&
      index !== 'i/-text' &&
      (worktree === 'w/crlf' || worktree === 'w/mixed'),
  )
  .map(({ path }) => path);

if (affected.length === 0) {
  console.log('Line endings: every tracked file uses Unix (LF) line endings.');
  process.exit(0);
}

if (fix) {
  for (const path of affected)
    writeFileSync(
      path,
      readFileSync(path).toString('latin1').replace(/\r\n/g, '\n'),
      'latin1',
    );
  console.log(
    `Converted ${affected.length} file(s) to Unix (LF) line endings:`,
  );
  for (const path of affected) console.log(`  ${path}`);
  // Git caches each file's size, and a size change alone makes it report the
  // file as modified, so `git status` would still list them. Re-adding a file
  // refreshes that cache; only do it where the content now matches the staged
  // copy exactly, so real uncommitted edits are never staged.
  const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const unchanged = affected.filter(
    (path) =>
      git(['hash-object', '--', path]) ===
      git(['ls-files', '-s', '--', path]).split(/\s+/)[1],
  );
  if (unchanged.length > 0) git(['add', '--', ...unchanged]);
  process.exit(0);
}

console.error(
  `These ${affected.length} file(s) have Windows (CRLF) line endings, but PICR uses Unix (LF) ones:`,
);
for (const path of affected) console.error(`  ${path}`);
console.error(`
Shell scripts with Windows line endings fail with errors such as
"set: pipefail: invalid option name". This usually means an editor saved them
with CRLF; see .editorconfig.

Fix: npm run fix:line-endings`);
process.exit(1);
