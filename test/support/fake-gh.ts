import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { livePidsWhere } from './daemon-host.js';
import { pathWithout } from './fake-ssh.js';

/** One pull request GitHub reports on a branch's ref. */
export interface FakePr {
  number: number;
  state?: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft?: boolean;
  /** The head commit's combined check state; null for none. */
  checks?: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
}

/** How the fake `gh` answers every later call. */
export type GhBehaviour =
  | {
      kind: 'answer';
      /** Each pull request into `acme/app`, by its head: `<branch>` of `acme/app`, or `<owner>/<name>:<branch>`. */
      prs: Readonly<Record<string, FakePr>>;
      /** Repositories GitHub does not resolve: their blocks are null and `gh` exits 1 with the partial body. */
      unresolved?: readonly string[];
      /** An error GitHub also reports on origin's block, failing the whole request. */
      originError?: string;
    }
  | { kind: 'exit'; code: number; stderr?: string }
  | { kind: 'hang' };

const ghCall = z.object({
  pid: z.number(),
  args: z.array(z.string()),
  /** The branches the GraphQL request asked for in any repository, sorted. */
  branches: z.array(z.string()),
  /** The repositories it asked for besides origin's, sorted. */
  forks: z.array(z.string()),
});

/** One run of the fake `gh`. */
export type GhCall = z.infer<typeof ghCall>;

/** The pull request URL the fake `gh` reports for `number`. */
export const fakePrUrl = (number: number): string => `https://github.com/acme/app/pull/${String(number)}`;

const SCRIPT = (dir: string): string => String.raw`#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = ${JSON.stringify(dir)};
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  let body = {};
  try {
    body = JSON.parse(input) ?? {};
  } catch {}
  const variables = body.variables ?? {};
  const query = typeof body.query === 'string' ? body.query : '';
  const end = query.indexOf('\nfragment ');
  const operation = end < 0 ? query : query.slice(0, end);
  const closing = (text, open) => {
    let depth = 0;
    for (let at = open; at < text.length; at++) {
      if (text[at] === '{') depth++;
      if (text[at] === '}' && --depth === 0) return at;
    }
    return text.length;
  };
  const shallow = (text) => {
    let depth = 0;
    let out = '';
    for (const char of text) {
      if (char === '}') depth--;
      if (depth === 0) out += char;
      if (char === '{') depth++;
    }
    return out;
  };
  const lookups = (text) => {
    const flat = shallow(text);
    return {
      refs: [...flat.matchAll(/(\w+): ref\(qualifiedName: \$(\w+)\)/g)].map(([, alias, v]) => [alias, String(variables[v]).replace(/^refs\/heads\//, '')]),
      heads: [...flat.matchAll(/(\w+): pullRequests\(headRefName: \$(\w+), first: 5, states: \[([A-Z, ]+)\]/g)].map(([, alias, v, states]) => [alias, String(variables[v]), states === 'OPEN']),
    };
  };
  const blocks = [...operation.matchAll(/(?:(\w+): )?repository\(owner: \$(\w+), name: \$(\w+)\) \{/g)].map((match) => {
    const open = match.index + match[0].length - 1;
    const text = operation.slice(open + 1, closing(operation, open));
    const parentAt = text.search(/\bparent \{/);
    const own = parentAt < 0 ? text : text.slice(0, parentAt) + text.slice(closing(text, text.indexOf('{', parentAt)) + 1);
    return { alias: match[1] ?? null, repository: variables[match[2]] + '/' + variables[match[3]], parent: parentAt >= 0, ...lookups(own) };
  });
  const branches = [...new Set(blocks.flatMap((b) => [...b.refs, ...b.heads].map(([, branch]) => branch)))].sort();
  const forks = blocks.filter((b) => b.alias !== null).map((b) => b.repository).sort();
  const call = path.join(dir, 'calls', String(process.hrtime.bigint()).padStart(24, '0') + '-' + process.pid);
  fs.writeFileSync(call + '.tmp', JSON.stringify({ pid: process.pid, args: process.argv.slice(2), branches, forks }));
  fs.renameSync(call + '.tmp', call + '.json');
  const behaviour = JSON.parse(fs.readFileSync(path.join(dir, 'behaviour.json'), 'utf8'));
  if (behaviour.kind === 'hang') {
    setInterval(() => undefined, 1 << 30);
    return;
  }
  if (behaviour.kind === 'exit') {
    process.stderr.write(behaviour.stderr ?? '');
    process.exit(behaviour.code);
  }
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const prs = Object.entries(behaviour.prs).map(([key, pr]) => {
    const colon = key.indexOf(':');
    const head = colon < 0 ? 'acme/app' : key.slice(0, colon);
    return {
      branch: colon < 0 ? key : key.slice(colon + 1),
      node: {
        number: pr.number,
        url: 'https://github.com/acme/app/pull/' + pr.number,
        state: pr.state ?? 'OPEN',
        isDraft: pr.isDraft ?? false,
        updatedAt: '2026-11-20T10:00:00Z',
        mergeable: pr.mergeable ?? 'MERGEABLE',
        reviewDecision: pr.reviewDecision ?? null,
        headRepository: { nameWithOwner: head },
        repository: { nameWithOwner: 'acme/app' },
        commits: { nodes: [{ commit: { statusCheckRollup: pr.checks === null ? null : { state: pr.checks ?? 'SUCCESS' } } }] },
      },
    };
  });
  const page = (nodes, openOnly) => ({ nodes: nodes.filter((node) => !openOnly || node.state === 'OPEN') });
  const data = {};
  const errors = [];
  for (const block of blocks) {
    const key = block.alias ?? 'repository';
    if ((behaviour.unresolved ?? []).some((r) => same(r, block.repository))) {
      data[key] = null;
      errors.push({ type: 'NOT_FOUND', path: [key], message: "Could not resolve to a Repository with the name '" + block.repository + "'." });
      continue;
    }
    const value = { nameWithOwner: block.repository };
    for (const [alias, branch] of block.refs) {
      const nodes = prs.filter((p) => p.branch === branch && same(p.node.headRepository.nameWithOwner, block.repository)).map((p) => p.node);
      value[alias] = { all: page(nodes, false), open: page(nodes, true) };
    }
    for (const [alias, branch, openOnly] of block.heads) {
      const into = same(block.repository, 'acme/app');
      value[alias] = page(into ? prs.filter((p) => p.branch === branch).map((p) => p.node) : [], openOnly);
    }
    if (block.parent) value.parent = null;
    data[key] = value;
  }
  if (behaviour.originError !== undefined) errors.push({ type: 'INTERNAL', path: ['repository'], message: behaviour.originError });
  process.stdout.write(JSON.stringify(errors.length === 0 ? { data } : { data, errors }));
  if (errors.length > 0) {
    process.stderr.write('gh: ' + errors[0].message + '\n');
    process.exitCode = 1;
  }
});
`;

/** A fake `gh` CLI in its own directory, to put first on a daemon's PATH. */
export class FakeGh {
  readonly bin: string;
  private readonly script: string;

  constructor(readonly dir: string) {
    this.bin = join(dir, 'bin');
    this.script = join(this.bin, 'gh');
    mkdirSync(this.bin, { recursive: true });
    mkdirSync(join(dir, 'calls'), { recursive: true });
    writeFileSync(this.script, SCRIPT(dir), { mode: 0o755 });
    this.behave({ kind: 'answer', prs: {} });
  }

  /** A PATH finding this `gh` before any other. */
  get path(): string {
    return `${this.bin}${delimiter}${process.env['PATH'] ?? ''}`;
  }

  /** A PATH with the usual commands and no `gh` at all. */
  pathWithoutGh(): string {
    return pathWithout(join(this.dir, 'no-gh'), new Set(['gh']));
  }

  /** Sets how every later call answers. */
  behave(behaviour: GhBehaviour): void {
    const file = join(this.dir, 'behaviour.json');
    writeFileSync(`${file}.tmp`, JSON.stringify(behaviour));
    renameSync(`${file}.tmp`, file);
  }

  /** Every call so far, in the order started. */
  calls(): GhCall[] {
    const dir = join(this.dir, 'calls');
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ghCall.parse(JSON.parse(readFileSync(join(dir, name), 'utf8'))));
  }

  /** Pids of the runs of this `gh` that are still alive. */
  running(): number[] {
    return livePidsWhere((cmdline) => cmdline[1] === this.script);
  }
}
