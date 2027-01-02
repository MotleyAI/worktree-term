# MCP

## Purpose & context

Stdio MCP server for coding agents: lists worktrees, stars one and starts a terminal in one, picked by branch name. A browser-link client of the hub for the length of one tool call. Leaf node.

## Building blocks

Leaf; see view `system`.

## Principles

1. Reaches worktrees only through the hub's browser link; never imports hub or daemon code. [enforced: arch_check:model-truth]
2. Sends only messages a page sends. [review]
3. Holds no hub session between tool calls. [review]
4. Writes only MCP messages to stdout. [review]

## Rationale

One path to the daemons for pages and agents keeps their behaviour from drifting apart.
