// @ai
// The push checks skip a draft pull request and run when it becomes ready
// (owner, 2026-11-01). A scheduled Main check calls qariah-checks.yml with no
// pull request: the same `if` lets those runs through. Since #1843 test.yml and
// lint.yml do not run on a pull request (qariah-checks.yml runs their steps), and
// pr-contract.yml skips a draft too.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const workflow = file =>
  readFileSync(
    new URL(`../../.github/workflows/${file}`, import.meta.url),
    'utf8',
  );
const draftIf = job =>
  new RegExp(
    `\\n {2}${job}:\\n(?: {4}(?:#.*|name: .*)\\n)* {4}if: github\\.event\\.pull_request\\.draft != true\\n`,
  );

test('pr-contract.yml: a draft skips; ready_for_review and an edit of a ready PR run', () => {
  const text = workflow('pr-contract.yml');
  assert.match(text, /ready_for_review/);
  assert.match(text, /edited/);
  assert.match(text, draftIf('pr-contract'));
});

for (const file of ['test.yml', 'lint.yml']) {
  test(`${file}: no pull_request trigger (qariah-checks.yml runs its step on a PR)`, () => {
    assert.doesNotMatch(workflow(file), /^\s*pull_request:/m);
  });
}

for (const [file, job] of [
  ['url-leak-guard.yml', 'url-leaks'],
  ['qariah-checks.yml', 'qariah'],
]) {
  test(`${file}: a draft skips, and ready_for_review and later pushes run`, () => {
    const text = readFileSync(
      new URL(`../../.github/workflows/${file}`, import.meta.url),
      'utf8',
    );
    assert.match(
      text,
      /pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\]/,
    );
    assert.match(
      text,
      new RegExp(
        `\\n {2}${job}:\\n(?: {4}#.*\\n)* {4}if: github\\.event\\.pull_request\\.draft != true\\n`,
      ),
    );
  });
}
