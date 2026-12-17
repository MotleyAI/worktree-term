## Context

See proposal.md for why. The page computes the repo groups (`src/web/ui/groups.ts`) from each host's listed repos and the origins in each repo's `repoState`; the hub never learns origins. A group's key is `origin:<origin>`, or `<host name>:<repo>` while the repo's origin is null or not yet known. So right after a reload, and while a remote host is down, some groups are keyed by their repo rather than their origin.

Preset reordering is the model for this change: a configuration edit in `src/hub/config/editor.ts`, a broadcast to sessions, and HTML5 drag-and-drop with a drop-gap mark in the preset list in `src/web/ui/app.tsx`.

Principles that apply:
- system 1, 2: imports only along model arrows, through each element's `index.ts`;
- system 5: `tabOrder` is schema-parsed at the config boundary and on the wire;
- system 8: tests in each tier;
- protocol 2–4: the schema is the type, decoding is strict, the browser-link version is bumped;
- hub 5: the order is config, the one state the hub owns;
- web 1: the ordering functions are pure;
- web 2: only `client` encodes and decodes the new messages.

No model or arc42 edit is needed. The `web`, `hub` and `protocol` specs keep their current element mapping.

## Goals / Non-Goals

**Goals:**
- One order per hub, shared live by every page, stable across changes in which repo comes first in a group.
- No loss of a group's place because its host is down or its origin has not arrived yet when the user drops.

**Non-Goals:**
- A keyboard shortcut for moving a tab (decision 3).
- Optimistic reordering before the hub answers (decision 7).
- Merging concurrent drops from two pages: the last write wins.
- Sharing the order with a remote host's own hub, which has its own `config.json`.
- Caching origins in the page to avoid the brief shift after a reload (decision 9).

## Decisions

1. **The order lives in the hub's `config.json`, not in a per-browser preference.** Options: a hub config key with new browser-link messages, or `localStorage` like the filter switches. Taken: the hub, since the issue requires the order to follow the user across pages and machines, and the preset order already lives there. (user)
2. **Stored keys with no tab are kept while they could return and dropped once they cannot.** Options: keep them when they could return and drop provably dead ones; keep every key forever under a cap; store only the order shown. Taken: the first. A down host's group, or a group whose origin has not arrived yet, keeps its place, and `config.json` does not collect dead keys. (user)
   - The page decides this on each drop. A key `origin:<origin>` is alive while some listed or kept repo's origin is unknown.
   - Every other key with no tab is dead: a repo of unknown origin is already shown under its own key, so its key is always a shown tab's key. This is the approved rule ("a `<host>:<repo>` key is alive only while that host has that repo with its origin unknown"), stated by what it implies. (default)
3. **No keyboard shortcut for moving tabs.** Options: none; Ctrl+Alt+Shift+Left/Right; Alt+Shift+Left/Right while a tab has keyboard focus. Taken: none.
   - Reordering is rare.
   - Page shortcuts are taken from terminal programs.
   - Ctrl+Alt+Shift+arrows clash with workspace switching on common Linux desktops.
   - A focus-dependent Alt+Shift chord is hard to discover.
   - A shortcut can be added later without changing the stored format. (user)
4. **The page sends the whole order; the hub stores it as given.** A single-move message cannot be applied to a partial order: with nothing stored and tabs `a b c`, "move `c` before `b`" would store `[c, b]` and show `c b a`. (default)
5. **The hub treats keys as opaque strings, checking only their shape and limits.** It has no origins, so it cannot judge a key. (default)
6. **`tabOrder` is sent in the handshake, after `editor` and before `hosts`.** The page then knows the order before it builds its first tabs, so they are not reordered on first paint. (default)
7. **No optimistic reorder: tabs move when the hub's `tabOrder` arrives.** This matches presets, keeps every page showing the same order, and makes a refusal leave the tabs untouched. (default)
8. **Limits: at most 1024 keys, each 1–4161 characters.**
   - 1024 is the protocol's existing per-message entry cap, far above 64 hosts × 256 repos of real groups.
   - 4161 = 64 (host name) + 1 (`:`) + 4096 (path), the longest key; `origin:` + 4096 is shorter. (default)
9. **The brief tab shift after a reload is accepted.** Until a repo's `repoState` arrives its tab is keyed by the repo, so it trails and then moves to its stored place. This takes milliseconds locally, and lasts until the host connects for a remote-only group. It follows from keying the order by group, and it is the same way tabs already merge after a reload. (default)
10. **An empty `setTabOrder` removes `tabOrder` from the file, and an order equal to the stored one is a no-op.** Same as an editor reset, and as a preset move to its own position. (default)
11. **Handshake requirement and scenario updated for `tabOrder`.** The hub delta modifies "Browser session handshake" and its "Presets before hosts" scenario to `presets`, `editor`, `tabOrder`, `hosts`, with a process test. (codex)
12. **The page holds the last `tabOrder` received in the client store.** The shown tabs, the fallback "first tab" selection and Alt+Left/Right all derive from it, so an order arriving at any time applies everywhere. (codex)
13. **"Dragging does not select" pinned by an e2e test, with no extra click-suppression rule.** Browsers fire no click after a native drag, so a rule would describe nothing. The test guards against a regression. (codex, folded in part)
14. **E2E tests for the gap mark, a cancelled drag and a drop beside itself.** Each must send nothing and leave no mark. (codex)
15. **The sent-order rule is defined for runs of absent keys.** Dead keys are removed first. Each kept key then goes directly after the nearest earlier stored key that is itself sent, or first when there is none, so surviving stored keys keep their relative order. Unit tests cover a dead key leading, in the middle, and several absent keys in a row. (codex)
16. **The web "Repo tabs" requirement's fixed-order sentence is replaced.** It now says: stored order first, then hub position, unknown keys ignored, new orders applied live. New scenarios cover reload, a second page, new groups and ignored keys. (codex)

## Risks / Trade-offs

- [A drop made before origins arrive could wipe the order] → Decision 2 keeps every `origin:` key while any origin is unknown.
- [Two pages dropping at the same time] → The last write wins; both pages then show the stored order, since each applies only what the hub sends.
- [Stale keys after a repo is removed] → They are ignored for display and dropped on the next drop once every origin is known.
- [A hand-edited `tabOrder` that is invalid] → It makes the configuration invalid like any other key: the start fails naming `tabOrder`, and a new session keeps the last valid configuration.
- [Drag events on a tab that holds a remove button] → The remove button stays a normal click target, and an e2e scenario pins that it still works.

## Migration Plan

- The browser-link version goes to 18.
- An open page of version 17 gets `version-mismatch` on reconnect and reloads the new bundle, as for any browser-link change.
- Daemons are untouched.
- A `config.json` without `tabOrder` keeps today's order.
- Rollback: an older hub refuses a `config.json` holding `tabOrder` as an unknown key, so remove the key by hand before downgrading.
