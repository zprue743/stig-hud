# ASTRA MCP server

Lets a coding agent work with an ASTRA instance: look up STIG rules, read a repository's checklist, and propose a status with citations from the code.

The agent has the authority of an ASTRA scan and no more. A proposal is checked against the code (every quoted line must really be in the file at that commit) and then waits for a reviewer. There is no tool that sets or accepts a status.

## Tools

| Tool | What it does |
| --- | --- |
| `list_benchmarks` | The benchmarks and releases in the library. |
| `search_rules` | Finds rules by words, ID (V-, SV-, APSC-DV-), CCI, category or skill family. |
| `get_rule` | One rule in full, with how the rule pack checks it. |
| `get_checklist_summary` | Counts by status and category for a repository. |
| `list_items` | Checklist items, filtered by status, category or a waiting proposal. |
| `get_item` | One item with its evidence, pending proposal and history. |
| `propose_status` | Proposes Open, Not a finding or Not applicable for one rule, with citations. |

A repository is named by its full path as ASTRA shows it (`group/project`) or by its ID.

## Set up

1. In ASTRA, open **API tokens** and make a token. It is shown once. The token acts as you: it sees the teams you see, and it stops working when it expires, when you revoke it, or when your access is removed. Proposing needs the reviewer role in the repository's team. A token never has admin powers.
2. Build the server. It is one file with no dependencies besides Node 22:

   ```sh
   pnpm install
   pnpm --filter @astra/mcp build
   # packages/mcp/dist/astra-mcp.mjs
   ```

   Copy `astra-mcp.mjs` wherever you like; it runs on its own.
3. Register it with your agent. It reads two environment variables: `ASTRA_URL` (where ASTRA is) and `ASTRA_TOKEN`.

Claude Code:

```sh
claude mcp add --env ASTRA_URL=https://astra.example.org --env ASTRA_TOKEN=astra_... --transport stdio astra -- node /path/to/astra-mcp.mjs
```

Codex:

```sh
codex mcp add astra --env ASTRA_URL=https://astra.example.org --env ASTRA_TOKEN=astra_... -- node /path/to/astra-mcp.mjs
```

Any agent that reads an `mcpServers` block:

```json
{
  "mcpServers": {
    "astra": {
      "command": "node",
      "args": ["/path/to/astra-mcp.mjs"],
      "env": { "ASTRA_URL": "https://astra.example.org", "ASTRA_TOKEN": "astra_..." }
    }
  }
}
```

Keep the token out of files you commit. Where the agent supports it, pass the token from your own environment instead of writing it into a project file.

## The rule skills

ASTRA's scans use one skill per family of rules, in `packs/asd/skills/`. Each is a folder with a `SKILL.md` that says where the evidence for those rules usually is and what counts as a finding. Giving the same skills to your agent makes its proposals follow the method ASTRA's own scans use. `get_rule` names the family a rule belongs to.

For Claude Code, copy the folders into the project's `.claude/skills/` (or `~/.claude/skills/` for every project):

```sh
mkdir -p .claude/skills && cp -R /path/to/astra/packs/asd/skills/* .claude/skills/
```

Other agents that support skills take the same folders in their own skills directory.

## What a refusal looks like

`propose_status` comes back as an error, with nothing recorded, when:

- a citation's file is not at that commit (`file_not_found`), its lines are out of range (`bad_range`), or the quote is not in the file (`quote_mismatch`);
- Open or Not a finding has no citation;
- the token's owner is not a reviewer in that team, or cannot see the repository.

The commit has to be on the code host ASTRA is connected to, so push the branch first and pass it as `ref`. Not a finding on a CAT I rule is never proposed by an agent: the item is flagged for a person to decide.

## Not proven yet

The server is tested against a fake ASTRA and was run once against a local ASTRA. It has not been used from a real agent session, and `propose_status` has not been run against a real GitHub or GitLab.
