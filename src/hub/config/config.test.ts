import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConfigError,
  ConfigSource,
  DEFAULT_EDITOR,
  DEFAULT_PORT,
  effectivePresets,
  loadConfig,
  nextHostPort,
  parseConfig,
} from './index.js';

const HOME = '/home/u';

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'wtd-config-')));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const parse = (value: unknown): ReturnType<typeof parseConfig> => parseConfig(JSON.stringify(value), HOME);

/** The ConfigError message `value` is refused with. */
const problem = (text: string | null): string => {
  try {
    parseConfig(text, HOME);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error(`accepted ${String(text)}`);
};

const paths = (n: number): string[] => Array.from({ length: n }, (_, i) => `/r/${String(i)}`);

const SHELL = [{ name: 'shell', command: null }];
const CLAUDE = { name: 'claude', command: 'claude' };
/** The presets of a configuration without `presets`. */
const DEFAULT_PRESETS = [...SHELL, CLAUDE, { name: 'codex', command: 'codex' }];

const presets = (n: number): { name: string; command: string | null }[] =>
  Array.from({ length: n }, (_, i) => ({ name: `p${String(i)}`, command: null }));

describe('parseConfig', () => {
  it('uses port 7417, no repos and the shell, claude and codex presets for a missing file', () => {
    expect(DEFAULT_PORT).toBe(7417);
    expect(parseConfig(null, HOME)).toEqual({
      port: 7417,
      repos: [],
      roots: ['~'],
      presets: DEFAULT_PRESETS,
      hosts: [],
      terminalMemory: {},
      editor: 'kate',
      tabOrder: [],
    });
  });

  it('uses the defaults for an empty object', () => {
    expect(parse({})).toEqual({
      port: 7417,
      repos: [],
      roots: ['~'],
      presets: DEFAULT_PRESETS,
      hosts: [],
      terminalMemory: {},
      editor: 'kate',
      tabOrder: [],
    });
  });

  it.each([1024, 8080, 65535])('accepts port %d', (port) => {
    expect(parse({ port }).port).toBe(port);
  });

  it.each([
    ['1023', 1023],
    ['65536', 65536],
    ['fractional', 8080.5],
    ['a string', '8080'],
    ['null', null],
  ])('refuses a %s port, naming the key', (_name, port) => {
    expect(problem(JSON.stringify({ port }))).toContain('port');
  });

  it('keeps absolute repo paths in order', () => {
    expect(parse({ repos: ['/b/app', '/a/app'] }).repos).toEqual(['/b/app', '/a/app']);
  });

  it('expands ~/ against the home directory', () => {
    expect(parse({ repos: ['~/src/app'] }).repos).toEqual(['/home/u/src/app']);
  });

  it('does not resolve symbolic links', () => {
    mkdirSync(join(dir, 'real', 'repo'), { recursive: true });
    symlinkSync(join(dir, 'real'), join(dir, 'link'));
    expect(parseConfig(JSON.stringify({ repos: [join(dir, 'link', 'repo'), '~/repo'] }), join(dir, 'link')).repos).toEqual([
      join(dir, 'link', 'repo'),
      join(dir, 'link', 'repo'),
    ]);
  });

  it.each([
    ['a relative path', 'src/app'],
    ['an empty path', ''],
    ['a bare ~', '~'],
    ['another user’s home', '~bob/app'],
    ['a path with NUL', '/a\u0000b'],
    ['a path over 4096 characters', '/' + 'a'.repeat(4096)],
    ['a number', 7],
  ])('refuses %s as a repo, naming the key', (_name, repo) => {
    expect(problem(JSON.stringify({ repos: [repo] }))).toContain('repos');
  });

  it('accepts 256 repos and refuses 257', () => {
    expect(parse({ repos: paths(256) }).repos).toHaveLength(256);
    expect(problem(JSON.stringify({ repos: paths(257) }))).toContain('repos');
  });

  it('refuses repos that are not a list', () => {
    expect(problem(JSON.stringify({ repos: '/a' }))).toContain('repos');
  });

  it('refuses an unknown key, naming it', () => {
    expect(problem(JSON.stringify({ port: 8080, theme: 'dark' }))).toContain('theme');
  });

  it('keeps exactly the listed presets in their order', () => {
    expect(parse({ presets: [CLAUDE, ...SHELL] }).presets).toEqual([CLAUDE, ...SHELL]);
    expect(parse({ presets: [CLAUDE] }).presets).toEqual([CLAUDE]);
  });

  it('accepts names that differ only by case or whitespace', () => {
    const list = [
      { name: 'a', command: null },
      { name: 'A', command: null },
      { name: 'a ', command: 'x' },
    ];
    expect(parse({ presets: list }).presets).toEqual(list);
  });

  it('accepts names and commands at their length limits, keeping them as written', () => {
    const list = [
      { name: 'n'.repeat(64), command: 'c'.repeat(4096) },
      { name: ' a ', command: 'x' },
    ];
    expect(parse({ presets: list }).presets).toEqual(list);
  });

  it('accepts 64 presets and refuses 65', () => {
    expect(parse({ presets: presets(64) }).presets).toEqual(presets(64));
    expect(problem(JSON.stringify({ presets: presets(65) }))).toContain('presets');
  });

  it.each([
    ['an empty list', []],
    [
      'two presets named a',
      [
        { name: 'a', command: null },
        { name: 'a', command: 'x' },
      ],
    ],
    ['a blank name', [{ name: '   ', command: null }]],
    ['a name of tabs and spaces', [{ name: ' \t ', command: null }]],
    ['an empty name', [{ name: '', command: null }]],
    ['a name over 64 characters', [{ name: 'n'.repeat(65), command: null }]],
    ['an empty command', [{ name: 'a', command: '' }]],
    ['a command over 4096 characters', [{ name: 'a', command: 'c'.repeat(4097) }]],
    ['an unknown key in a preset', [{ name: 'a', command: null, icon: 'x' }]],
    ['a preset that is not an object', ['a']],
    ['a single object instead of a list', { name: 'a', command: null }],
  ])('refuses %s as presets, naming the key', (_name, value) => {
    const message = problem(JSON.stringify({ presets: value }));
    expect(message).toContain('presets');
    expect(message).not.toContain('\n');
  });

  it.each([
    ['an array', '[]'],
    ['null', 'null'],
    ['a number', '1'],
    ['a string', '"x"'],
    ['invalid JSON', '{"port":'],
  ])('refuses %s', (_name, text) => {
    expect(problem(text)).not.toBe('');
  });

  it('defaults the local discovery roots to ~ and keeps given roots unexpanded', () => {
    expect(parse({}).roots).toEqual(['~']);
    expect(parse({ roots: ['~', '~/src', '/srv/git'] }).roots).toEqual(['~', '~/src', '/srv/git']);
  });

  it('accepts 32 roots and refuses 33', () => {
    expect(parse({ roots: paths(32) }).roots).toHaveLength(32);
    expect(problem(JSON.stringify({ roots: paths(33) }))).toContain('roots');
  });

  it.each([
    ['an empty list', []],
    ['a relative root', ['src']],
    ['a bare ~/', ['~/']],
    ['another user’s home', ['~bob/src']],
    ['a root with NUL', ['/a\u0000b']],
    ['a root over 4096 characters', ['/' + 'a'.repeat(4096)]],
    ['a number', [1]],
    ['a single string', '~'],
  ])('refuses %s as roots, naming the key', (_name, roots) => {
    expect(problem(JSON.stringify({ roots }))).toContain('roots');
  });

  it('lists remote hosts in order with their repos and roots, defaulting both', () => {
    const config = parse({
      hosts: [
        { name: 'b', ssh: 'b.example.org', repos: ['/srv/app'], roots: ['~/src'] },
        { name: 'a.1_x-y', ssh: 'user@a' },
      ],
    });
    expect(config.hosts).toEqual([
      { name: 'b', ssh: 'b.example.org', port: null, repos: ['/srv/app'], roots: ['~/src'] },
      { name: 'a.1_x-y', ssh: 'user@a', port: null, repos: [], roots: ['~'] },
    ]);
  });

  it('accepts 63 hosts and refuses 64', () => {
    const hosts = (n: number): unknown[] => Array.from({ length: n }, (_, i) => ({ name: `h${String(i)}`, ssh: `h${String(i)}` }));
    expect(parse({ hosts: hosts(63) }).hosts).toHaveLength(63);
    expect(problem(JSON.stringify({ hosts: hosts(64) }))).toContain('hosts');
  });

  it.each([
    ['an option-like alias', '-oProxyCommand=x'],
    ['an alias with a space', 'a b'],
    ['an alias with a tab', 'a\tb'],
    ['an alias with a control character', 'a\u0007b'],
    ['an empty alias', ''],
    ['a 256-character alias', 'h'.repeat(256)],
    ['a numeric alias', 7],
  ])('refuses %s, naming ssh', (_name, ssh) => {
    expect(problem(JSON.stringify({ hosts: [{ name: 'box', ssh }] }))).toContain('ssh');
  });

  it('accepts a 255-character alias', () => {
    expect(parse({ hosts: [{ name: 'box', ssh: 'h'.repeat(255) }] }).hosts[0]?.ssh).toBe('h'.repeat(255));
  });

  it.each([
    ['an empty name', ''],
    ['a name with a space', 'my box'],
    ['a name with a slash', 'a/b'],
    ['a name with a colon', 'a:b'],
    ['a 65-character name', 'h'.repeat(65)],
  ])('refuses %s, naming the key', (_name, name) => {
    expect(problem(JSON.stringify({ hosts: [{ name, ssh: 'box' }] }))).toContain('name');
  });

  it('refuses duplicate host names, naming hosts', () => {
    expect(
      problem(
        JSON.stringify({
          hosts: [
            { name: 'box', ssh: 'a' },
            { name: 'box', ssh: 'b' },
          ],
        }),
      ),
    ).toContain('hosts');
  });

  it.each([
    ['a home-relative repo', ['~/app']],
    ['a relative repo', ['app']],
    ['257 repos', paths(257)],
  ])('refuses %s on a remote host, naming repos', (_name, repos) => {
    expect(problem(JSON.stringify({ hosts: [{ name: 'box', ssh: 'box', repos }] }))).toContain('repos');
  });

  it('refuses a remote host’s invalid roots, naming roots', () => {
    expect(problem(JSON.stringify({ hosts: [{ name: 'box', ssh: 'box', roots: ['src'] }] }))).toContain('roots');
  });

  it.each([
    ['an unknown key', { name: 'box', ssh: 'box', user: 'u' }, 'user'],
    ['a missing alias', { name: 'box' }, 'ssh'],
    ['a missing name', { ssh: 'box' }, 'name'],
  ])('refuses a host with %s, naming the key', (_name, host, key) => {
    expect(problem(JSON.stringify({ hosts: [host] }))).toContain(key);
  });

  describe('host ports', () => {
    const withPorts = (...ports: unknown[]): unknown => ({
      hosts: ports.map((port, i) => ({ name: `h${String(i)}`, ssh: `h${String(i)}`, port })),
    });

    it.each([1024, 7418, 65535])('accepts port %i', (port) => {
      expect(parse(withPorts(port)).hosts[0]?.port).toBe(port);
    });

    it('gives a host without a port the port null', () => {
      expect(parse({ hosts: [{ name: 'box', ssh: 'box' }] }).hosts[0]?.port).toBeNull();
    });

    it.each([
      ['1023', 1023],
      ['65536', 65536],
      ['a fraction', 7418.5],
      ['a string', '7418'],
      ['null', null],
    ])('refuses %s, naming port', (_name, port) => {
      expect(problem(JSON.stringify(withPorts(port)))).toContain('port');
    });

    it('refuses two hosts with the same port, naming port', () => {
      expect(problem(JSON.stringify(withPorts(7420, 7420)))).toContain('port');
    });

    it('refuses a host port equal to the hub port, naming port', () => {
      expect(problem(JSON.stringify({ port: 9000, hosts: [{ name: 'box', ssh: 'box', port: 9000 }] }))).toContain('port');
    });

    it('refuses a host port equal to the default hub port when the hub port is absent, naming port', () => {
      expect(problem(JSON.stringify(withPorts(DEFAULT_PORT)))).toContain('port');
    });

    it('accepts a host port of 7417 when the hub listens elsewhere', () => {
      expect(parse({ port: 9000, hosts: [{ name: 'box', ssh: 'box', port: 7417 }] }).hosts[0]?.port).toBe(7417);
    });

    it('still refuses an unknown key in a host with a port, naming it', () => {
      expect(problem(JSON.stringify({ hosts: [{ name: 'box', ssh: 'box', port: 7418, user: 'u' }] }))).toContain('user');
    });
  });

  it('refuses hosts that are not a list', () => {
    expect(problem(JSON.stringify({ hosts: { name: 'box', ssh: 'box' } }))).toContain('hosts');
  });

  it('states its problem on one line', () => {
    expect(problem(JSON.stringify({ port: 1, repos: ['x'], extra: 1 }))).not.toContain('\n');
  });
});

describe('nextHostPort', () => {
  it.each([
    ['one above the hub port without host ports', 7417, [], 7418],
    ['one above the highest held port', 7417, [7418, 7425], 7426],
    ['above a higher port held while a lower one was freed', 7417, [7419], 7420],
    ['above the hub port when it is the highest', 9000, [7418], 9001],
    ['the lowest free port from 1024 when above 65535', 65535, [1024], 1025],
    ['the lowest free port, skipping the hub port', 1024, [65535], 1025],
  ])('gives %s', (_name, hub, held, port) => {
    expect(nextHostPort(hub, held)).toBe(port);
  });

  it('gives null when every port is taken', () => {
    const held = Array.from({ length: 65535 - 1024 }, (_, i) => 1024 + i);
    expect(nextHostPort(65535, held)).toBeNull();
  });
});

describe('loadConfig', () => {
  it('uses the defaults for a missing file without creating it or its directory', async () => {
    const path = join(dir, 'worktree-term', 'config.json');
    expect(await loadConfig(path, HOME)).toEqual({
      port: 7417,
      repos: [],
      roots: ['~'],
      presets: DEFAULT_PRESETS,
      hosts: [],
      terminalMemory: {},
      editor: 'kate',
      tabOrder: [],
    });
    expect(existsSync(join(dir, 'worktree-term'))).toBe(false);
  });

  it('reads the file', async () => {
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ port: 9000, repos: ['~/app'], roots: ['~'], presets: [CLAUDE], hosts: [] }));
    expect(await loadConfig(path, HOME)).toEqual({
      port: 9000,
      repos: ['/home/u/app'],
      roots: ['~'],
      presets: [CLAUDE],
      hosts: [],
      terminalMemory: {},
      editor: 'kate',
      tabOrder: [],
    });
  });

  it('fails with one line naming the file and the problem', async () => {
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ theme: 'dark' }));
    const loading = loadConfig(path, HOME);
    await expect(loading).rejects.toBeInstanceOf(ConfigError);
    await expect(loadConfig(path, HOME)).rejects.toThrow(path);
    await expect(loadConfig(path, HOME)).rejects.toThrow('theme');
    await expect(loadConfig(path, HOME)).rejects.toThrow(/^[^\n]*$/);
  });

  it('fails with one line naming the file and presets for invalid presets', async () => {
    const path = join(dir, 'config.json');
    writeFileSync(
      path,
      JSON.stringify({
        presets: [
          { name: 'a', command: null },
          { name: 'a', command: null },
        ],
      }),
    );
    const loading = loadConfig(path, HOME);
    await expect(loading).rejects.toBeInstanceOf(ConfigError);
    await expect(loadConfig(path, HOME)).rejects.toThrow(path);
    await expect(loadConfig(path, HOME)).rejects.toThrow('presets');
    await expect(loadConfig(path, HOME)).rejects.toThrow(/^[^\n]*$/);
  });
});

describe('ConfigSource', () => {
  const write = (path: string, value: unknown): void => {
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  };

  it('snapshots the file as it is when asked', async () => {
    const path = join(dir, 'config.json');
    write(path, { repos: ['/a'] });
    const source = new ConfigSource(path, HOME, await loadConfig(path, HOME));
    write(path, { repos: ['/a', '/b'] });
    expect(await source.snapshot()).toEqual({
      config: {
        port: 7417,
        repos: ['/a', '/b'],
        roots: ['~'],
        presets: DEFAULT_PRESETS,
        hosts: [],
        terminalMemory: {},
        editor: 'kate',
        tabOrder: [],
      },
      problem: null,
    });
  });

  it('keeps the last valid configuration and reports the problem of an invalid file', async () => {
    const path = join(dir, 'config.json');
    write(path, { repos: ['/a'] });
    const source = new ConfigSource(path, HOME, await loadConfig(path, HOME));
    write(path, { repos: ['/a', '/b'] });
    await source.snapshot();
    write(path, { repos: ['relative'] });
    const snapshot = await source.snapshot();
    expect(snapshot.config).toEqual({
      port: 7417,
      repos: ['/a', '/b'],
      roots: ['~'],
      presets: DEFAULT_PRESETS,
      hosts: [],
      terminalMemory: {},
      editor: 'kate',
      tabOrder: [],
    });
    expect(snapshot.problem).toContain('repos');
    write(path, '{');
    expect((await source.snapshot()).config.repos).toEqual(['/a', '/b']);
    write(path, { repos: ['/c'] });
    expect(await source.snapshot()).toEqual({
      config: {
        port: 7417,
        repos: ['/c'],
        roots: ['~'],
        presets: DEFAULT_PRESETS,
        hosts: [],
        terminalMemory: {},
        editor: 'kate',
        tabOrder: [],
      },
      problem: null,
    });
  });

  it('snapshots edited presets and keeps the last valid ones when they become invalid', async () => {
    const path = join(dir, 'config.json');
    write(path, { repos: ['/a'] });
    const source = new ConfigSource(path, HOME, await loadConfig(path, HOME));
    write(path, { repos: ['/a'], presets: [CLAUDE, ...SHELL] });
    expect(await source.snapshot()).toEqual({
      config: {
        port: 7417,
        repos: ['/a'],
        roots: ['~'],
        presets: [CLAUDE, ...SHELL],
        hosts: [],
        terminalMemory: {},
        editor: 'kate',
        tabOrder: [],
      },
      problem: null,
    });
    write(path, { repos: ['/b'], presets: [{ name: 'claude', command: '' }] });
    const snapshot = await source.snapshot();
    expect(snapshot.config).toEqual({
      port: 7417,
      repos: ['/a'],
      roots: ['~'],
      presets: [CLAUDE, ...SHELL],
      hosts: [],
      terminalMemory: {},
      editor: 'kate',
      tabOrder: [],
    });
    expect(snapshot.problem).toContain('presets');
  });

  it('uses the defaults once the file is removed', async () => {
    const path = join(dir, 'config.json');
    write(path, { port: 9000, repos: ['/a'], roots: ['~'], presets: [CLAUDE], hosts: [] });
    const source = new ConfigSource(path, HOME, await loadConfig(path, HOME));
    rmSync(path);
    expect(await source.snapshot()).toEqual({
      config: {
        port: 7417,
        repos: [],
        roots: ['~'],
        presets: DEFAULT_PRESETS,
        hosts: [],
        terminalMemory: {},
        editor: 'kate',
        tabOrder: [],
      },
      problem: null,
    });
  });
});

describe('README', () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');

  /** The text of the section headed `## <title>`. */
  const section = (title: string): string => {
    const start = readme.indexOf(`## ${title}\n`);
    if (start < 0) throw new Error(`README has no section ${title}`);
    const end = readme.indexOf('\n## ', start + 1);
    return readme.slice(start, end < 0 ? undefined : end);
  };

  const jsonBlocks = (text: string): string[] => [...text.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '');

  it('closes every code fence', () => {
    expect(readme.match(/^```/gm)?.length ?? 0).toSatisfy((n: number) => n % 2 === 0);
  });

  it('gives configuration examples that the hub accepts', () => {
    const blocks = jsonBlocks(section('Configuration'));
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) expect(() => parseConfig(block, HOME)).not.toThrow();
    expect(parseConfig(blocks[0] ?? '', HOME).presets).toEqual([CLAUDE, ...SHELL]);
  });

  it('gives a configuration example with remote hosts and discovery roots', () => {
    const configs = jsonBlocks(section('Configuration')).map((block) => parseConfig(block, HOME));
    expect(configs.some((config) => config.hosts.length > 0 && config.hosts.some((host) => host.repos.length > 0))).toBe(true);
    expect(configs.some((config) => config.roots.join() !== '~')).toBe(true);
  });

  it.each([
    'wtd install-local',
    'wtd install-local --systemd',
    'loginctl enable-linger',
    'wtd install-remote',
    '--node',
    'WTD_SSH',
    'MaxSessions',
  ])('documents %s', (text) => {
    expect(readme).toContain(text);
  });

  it('gives a configuration example with a host port', () => {
    const configs = jsonBlocks(section('Configuration')).map((block) => parseConfig(block, HOME));
    expect(configs.some((config) => config.hosts.some((host) => host.port !== null))).toBe(true);
  });

  it.each(['wtd ui <host>', 'wtd ui --print-code', 'AllowTcpForwarding'])('documents %s', (text) => {
    expect(readme).toContain(text);
  });

  it('gives a configuration example with an editor command', () => {
    const configs = jsonBlocks(section('Configuration')).map((block) => parseConfig(block, HOME));
    expect(configs.some((config) => config.editor !== DEFAULT_EDITOR && config.editor.includes('{path}'))).toBe(true);
  });

  it('documents the editor command syntax and that only local worktrees open', () => {
    const text = section('Configuration');
    expect(text).toContain('`editor`');
    expect(text).toContain('{path}');
    expect(text).toContain('kate');
    expect(readme).toMatch(/[Oo]pen in editor/);
  });

  it('tells Claude Code to ring the bell', () => {
    const [settings] = jsonBlocks(section('Attention marks'));
    expect(JSON.parse(settings ?? '')).toEqual({ preferredNotifChannel: 'terminal_bell' });
  });
});

describe('editor command', () => {
  it('defaults to kate', () => {
    expect(DEFAULT_EDITOR).toBe('kate');
    expect(parse({}).editor).toBe('kate');
  });

  it.each([
    ['a placeholder', 'code --new-window {path}'],
    ['a quoted word', `my-ed --title 'a b' {path}`],
    ['surrounding whitespace', ' kate '],
    ['4096 characters', 'e'.repeat(4096)],
  ])('keeps a command with %s as written', (_name, editor) => {
    expect(parse({ editor }).editor).toBe(editor);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['an unclosed quote', 'code "{path}'],
    ['a trailing backslash', 'code \\'],
    ['4097 characters', 'e'.repeat(4097)],
    ['null', null],
    ['a list', ['code', '{path}']],
  ])('refuses an editor command that is %s, naming editor', (_name, editor) => {
    expect(problem(JSON.stringify({ editor }))).toContain('editor');
  });

  it('names the file and editor when loading fails on it', async () => {
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ editor: 'code "{path}' }));
    await expect(loadConfig(file, HOME)).rejects.toThrow(new RegExp(`^${file}: .*editor`));
  });
});

describe('memory limits', () => {
  const TESTS = { name: 'tests', command: 'pytest', memory: { max: '24G', swapMax: '0' } };

  it('defaults terminalMemory to no limits', () => {
    expect(parse({}).terminalMemory).toEqual({});
    expect(parseConfig(null, HOME).terminalMemory).toEqual({});
  });

  it('accepts terminalMemory and a preset memory, keeping each as written', () => {
    const config = parse({ terminalMemory: { high: '16G' }, presets: [...SHELL, TESTS] });
    expect(config.terminalMemory).toEqual({ high: '16G' });
    expect(config.presets).toEqual([...SHELL, TESTS]);
  });

  it.each([
    ['a malformed size', { max: 'lots' }],
    ['an unknown key', { min: '1G' }],
    ['a size that is a number', { max: 1024 }],
    ['a list', ['16G']],
  ])('refuses terminalMemory with %s, naming terminalMemory', (_name, terminalMemory) => {
    const message = problem(JSON.stringify({ terminalMemory }));
    expect(message).toContain('terminalMemory');
    expect(message).not.toContain('\n');
  });

  it.each([
    ['a malformed size', { max: '64m' }],
    ['an unknown key', { min: '1G' }],
  ])('refuses a preset memory with %s, naming presets', (_name, memory) => {
    expect(problem(JSON.stringify({ presets: [{ name: 'tests', command: null, memory }] }))).toContain('presets');
  });

  it.each([
    ['terminalMemory high above a preset max', { high: '32G' }, { max: '16G' }],
    ['a preset high above terminalMemory max', { max: '16G' }, { high: '32G' }],
    ['a preset high above its own max', {}, { high: '2G', max: '1500M' }],
    ['high just above max across units', { high: '1025M' }, { max: '1G' }],
  ])('refuses %s after the merge, naming the preset', (_name, terminalMemory, memory) => {
    const message = problem(JSON.stringify({ terminalMemory, presets: [...SHELL, { name: 'tests', command: null, memory }] }));
    expect(message).toContain('tests');
    expect(message).not.toContain('\n');
  });

  it('refuses terminalMemory whose high is above its max, naming the first preset it applies to', () => {
    expect(problem(JSON.stringify({ terminalMemory: { high: '32G', max: '16G' } }))).toContain('shell');
  });

  it.each([
    ['percent and size', { high: '50%', max: '16G' }],
    ['size and percent', { high: '16G', max: '10%' }],
    ['equal sizes in other units', { high: '1024M', max: '1G' }],
    ['a high below max in bytes', { high: '1073741823', max: '1G' }],
    ['a swapMax above max', { max: '1G', swapMax: '8G' }],
  ])('accepts effective limits of %s', (_name, memory) => {
    expect(parse({ presets: [{ name: 'tests', command: null, memory }] }).presets[0]?.memory).toEqual(memory);
  });

  it('accepts a preset max that lifts terminalMemory high above terminalMemory max', () => {
    expect(() =>
      parse({ terminalMemory: { high: '32G', max: '16G' }, presets: [{ name: 'big', command: null, memory: { max: '64G' } }] }),
    ).not.toThrow();
  });

  it('names the file and terminalMemory when loading fails on it', async () => {
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ terminalMemory: { max: 'lots' } }));
    await expect(loadConfig(path, HOME)).rejects.toThrow(path);
    await expect(loadConfig(path, HOME)).rejects.toThrow('terminalMemory');
  });
});

describe('effective presets', () => {
  it("replace each terminalMemory key a preset's memory holds", () => {
    const config = parse({
      terminalMemory: { high: '16G', max: '32G' },
      presets: [...SHELL, { name: 'tests', command: 'pytest', memory: { max: '24G' } }],
    });
    expect(effectivePresets(config)).toEqual([
      { name: 'shell', command: null, memory: { high: '16G', max: '32G' } },
      { name: 'tests', command: 'pytest', memory: { high: '16G', max: '24G' } },
    ]);
  });

  it('carry no memory when the limits are empty', () => {
    expect(effectivePresets(parse({}))).toEqual(DEFAULT_PRESETS);
    expect(effectivePresets(parse({ presets: [{ name: 'tests', command: null, memory: {} }] }))).toEqual([
      { name: 'tests', command: null },
    ]);
  });

  it('carry a preset’s own limits without terminalMemory', () => {
    expect(effectivePresets(parse({ presets: [{ name: 'tests', command: null, memory: { swapMax: '0' } }] }))).toEqual([
      { name: 'tests', command: null, memory: { swapMax: '0' } },
    ]);
  });

  it('give the default presets terminalMemory', () => {
    expect(effectivePresets(parse({ terminalMemory: { max: '50%' } })).map((p) => p.memory)).toEqual([
      { max: '50%' },
      { max: '50%' },
      { max: '50%' },
    ]);
  });

  it('leave the configuration’s presets as written', () => {
    const config = parse({ terminalMemory: { high: '16G' }, presets: [{ name: 'tests', command: null, memory: { max: '24G' } }] });
    effectivePresets(config);
    expect(config.presets).toEqual([{ name: 'tests', command: null, memory: { max: '24G' } }]);
  });
});

describe('tab order', () => {
  const keys = (n: number): string[] => Array.from({ length: n }, (_, i) => `origin:example.com/r${String(i)}`);

  it('defaults to an empty order', () => {
    expect(parse({}).tabOrder).toEqual([]);
    expect(parseConfig(null, HOME).tabOrder).toEqual([]);
  });

  it('keeps the configured keys in their order', () => {
    expect(parse({ tabOrder: ['origin:github.com/acme/app', 'box:/srv/api'] }).tabOrder).toEqual([
      'origin:github.com/acme/app',
      'box:/srv/api',
    ]);
  });

  it('accepts keys naming no configured repo or host', () => {
    expect(parse({ tabOrder: ['origin:example.com/gone', 'nohost:/nowhere'] }).tabOrder).toEqual([
      'origin:example.com/gone',
      'nohost:/nowhere',
    ]);
  });

  it('accepts 1024 keys and a key of 4161 characters', () => {
    expect(parse({ tabOrder: keys(1024) }).tabOrder).toHaveLength(1024);
    const longest = `${'h'.repeat(64)}:/${'p'.repeat(4095)}`;
    expect(longest).toHaveLength(4161);
    expect(parse({ tabOrder: [longest] }).tabOrder).toEqual([longest]);
  });

  it.each([
    ['not a list', 'origin:github.com/acme/app'],
    ['a key listed twice', ['origin:github.com/acme/app', 'origin:github.com/acme/app']],
    ['an empty key', ['']],
    ['a key that is not a string', [1]],
    ['a key of 4162 characters', ['k'.repeat(4162)]],
    ['1025 keys', keys(1025)],
  ])('refuses a tab order that is %s, naming tabOrder', (_name, tabOrder) => {
    expect(problem(JSON.stringify({ tabOrder }))).toContain('tabOrder');
  });

  it('names the file and tabOrder when loading fails on it', async () => {
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ tabOrder: ['a:/x', 'a:/x'] }));
    await expect(loadConfig(file, HOME)).rejects.toThrow(new RegExp(`^${file}: .*tabOrder`));
  });
});
