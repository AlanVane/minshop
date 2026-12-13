import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// wrangler.template.jsonc is the deploy-button/provisioning source, and CI
// renders it into wrangler.jsonc before building. That means a binding or cron
// added to only one file never fails a build: the rendered config silently
// replaces the committed one. These tests pin the two files together so the
// drift surfaces here instead of on a deployed store.
//
// Only binding identity (family + binding/name) and cron expressions are
// compared. Per-instance values (worker name, database_id, bucket names) are
// placeholders in the template and are expected to differ; see
// scripts/provision-cf.sh and the substitution test in deploy-plan.test.mjs.

/**
 * JSONC-aware parse: strips // and block comments and trailing commas while
 * tracking string literals, so a `https://…` or `//` inside a quoted value is
 * never mistaken for a comment. Returns the parsed object or throws naming the
 * offending file.
 */
function parseJsonc(source, label) {
  let stripped = '';
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (char === '\n') {
        inLineComment = false;
        stripped += char;
      }
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index++;
      }
      continue;
    }
    if (inString) {
      stripped += char;
      if (char === '\\') {
        stripped += source[index + 1] ?? '';
        index++;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      stripped += char;
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      index++;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      index++;
      continue;
    }
    stripped += char;
  }

  // Trailing commas are legal JSONC but rejected by JSON.parse. Same
  // string-aware walk so a comma inside a value is untouched.
  let compact = '';
  inString = false;
  for (let index = 0; index < stripped.length; index++) {
    const char = stripped[index];
    if (inString) {
      compact += char;
      if (char === '\\') {
        compact += stripped[index + 1] ?? '';
        index++;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === ',') {
      let lookahead = index + 1;
      while (lookahead < stripped.length && /\s/.test(stripped[lookahead])) lookahead++;
      if (stripped[lookahead] === '}' || stripped[lookahead] === ']') continue;
    }
    compact += char;
  }

  try {
    return JSON.parse(compact);
  } catch (error) {
    throw new Error(`${label} is not valid JSONC: ${error.message}`);
  }
}

// Entries whose identity is a `name` (or `queue`) rather than `binding`.
// Every `binding`-style family is discovered generically, so only these
// need naming; add a family here if Wrangler introduces another name-keyed one.
const IDENTIFIER_KEYS = {
  send_email: 'name',
  ratelimits: 'name',
  'durable_objects.bindings': 'name',
  'queues.consumers': 'queue',
  workflows: 'name',
};

/**
 * Every declared binding as `family:identifier`, where family is the config
 * path (the binding TYPE) and identifier is the binding/name VALUE. Array
 * indexes are omitted so the sets compare structurally.
 */
function bindingIdentifiers(node, path = '', found = []) {
  if (Array.isArray(node)) {
    for (const entry of node) bindingIdentifiers(entry, path, found);
    return found;
  }
  if (!node || typeof node !== 'object') return found;

  const identifierKey = IDENTIFIER_KEYS[path];
  if (typeof node.binding === 'string') {
    found.push(`${path}:${node.binding}`);
  } else if (identifierKey && typeof node[identifierKey] === 'string') {
    found.push(`${path}:${node[identifierKey]}`);
  }

  for (const [key, value] of Object.entries(node)) {
    if (value && typeof value === 'object') {
      bindingIdentifiers(value, path ? `${path}.${key}` : key, found);
    }
  }
  return found;
}

function cronsOf(config) {
  const crons = config.triggers?.crons ?? [];
  return [...crons].sort();
}

function settingsOf(config) {
  return {
    compatibility_date: config.compatibility_date ?? null,
    compatibility_flags: config.compatibility_flags ?? [],
    cache: config.cache ?? null,
    observability: config.observability ?? null,
    ratelimits: (config.ratelimits ?? [])
      .map((entry) => ({
        name: entry.name,
        limit: entry.simple?.limit ?? null,
        period: entry.simple?.period ?? null,
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name))),
  };
}

function factsOf(source, label) {
  const config = parseJsonc(source, label);
  return {
    bindings: [...new Set(bindingIdentifiers(config))].sort(),
    crons: cronsOf(config),
    settings: settingsOf(config),
    vars: config.vars ?? {},
  };
}

function expectNoDrift(left, right, leftName, rightName) {
  // Guard against a vacuous pass: a parser regression that returns nothing
  // would make the comparisons below trivially equal.
  for (const required of ['d1_databases:DB', 'r2_buckets:BUCKET', 'r2_buckets:FILES']) {
    expect(left.bindings, `${leftName} lost ${required}`).toContain(required);
    expect(right.bindings, `${rightName} lost ${required}`).toContain(required);
  }
  expect(left.crons, `${leftName} declares no cron`).toContain('*/5 * * * *');
  expect(right.crons, `${rightName} declares no cron`).toContain('*/5 * * * *');

  expect(
    left.bindings.filter((binding) => !right.bindings.includes(binding)),
    `bindings in ${leftName} but missing from ${rightName}`,
  ).toEqual([]);
  expect(
    right.bindings.filter((binding) => !left.bindings.includes(binding)),
    `bindings in ${rightName} but missing from ${leftName}`,
  ).toEqual([]);
  expect(left.crons, `${leftName} and ${rightName} cron schedules differ`).toEqual(right.crons);
  expect(
    left.settings,
    `${leftName} and ${rightName} runtime settings differ`,
  ).toEqual(right.settings);

  // Vars may intentionally differ: the template seeds wizard defaults, while a
  // live store may rely on config.ts / D1. A key present in BOTH files with a
  // different value is still drift.
  const sharedKeys = Object.keys(left.vars).filter((key) => key in right.vars);
  expect(
    Object.fromEntries(sharedKeys.map((key) => [key, left.vars[key]])),
    `${leftName} and ${rightName} shared vars differ`,
  ).toEqual(
    Object.fromEntries(sharedKeys.map((key) => [key, right.vars[key]])),
  );
}

describe('wrangler config drift (working tree)', () => {
  it('keeps bindings and crons identical across wrangler.jsonc and the template', () => {
    expectNoDrift(
      factsOf(readFileSync('wrangler.jsonc', 'utf8'), 'wrangler.jsonc'),
      factsOf(readFileSync('wrangler.template.jsonc', 'utf8'), 'wrangler.template.jsonc'),
      'wrangler.jsonc',
      'wrangler.template.jsonc',
    );
  });
});

// CI overwrites wrangler.jsonc by rendering the template, so the working-tree
// comparison above is blind to a drifted COMMITTED file during CI. Comparing
// both files as committed in HEAD restores that signal in the very job that
// would otherwise hide it.
function showFromHead(path) {
  try {
    return execFileSync('git', ['show', `HEAD:${path}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

const headCommitted = showFromHead('wrangler.jsonc');
const headTemplate = showFromHead('wrangler.template.jsonc');

describe.skipIf(!headCommitted || !headTemplate)('wrangler config drift (committed HEAD)', () => {
  it('keeps bindings and crons identical across the committed files', () => {
    expectNoDrift(
      factsOf(headCommitted, 'HEAD:wrangler.jsonc'),
      factsOf(headTemplate, 'HEAD:wrangler.template.jsonc'),
      'HEAD:wrangler.jsonc',
      'HEAD:wrangler.template.jsonc',
    );
  });
});

describe('parseJsonc', () => {
  it('keeps URLs and comment-like sequences inside strings intact', () => {
    const parsed = parseJsonc(
      `{
        // a real comment
        "url": "https://example.com/a//b",
        "note": "not /* a comment */ either",
        "list": [1, 2,],
      }`,
      'inline fixture',
    );
    expect(parsed).toEqual({
      url: 'https://example.com/a//b',
      note: 'not /* a comment */ either',
      list: [1, 2],
    });
  });
});
