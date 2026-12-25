# ASTRA MCP server

Lets a coding agent work with an ASTRA instance: look up STIG rules, read a repository's checklist, propose a status with citations from the code, and start and follow scans.

The agent has the authority of an ASTRA scan and no more. A proposal is checked against the code (every quoted line must really be in the file at that commit) and then waits for a reviewer. There is no tool that sets or accepts a status.

Everything one agent session proposes on one commit is one entry on the repository's Scans page, marked "Agent review" and carrying the agent's name.

## Tools

| Tool | What it does |
| --- | --- |
| `list_benchmarks` | The benchmarks and releases in the library. |
| `search_rules` | Finds rules by words, ID (V-, SV-, APSC-DV-), CCI, category or skill family. |
| `get_rule` | One rule in full, with how the rule pack checks it. |
| `get_review_method` | How to review a family of rules, and how to write finding details. |
| `get_checklist_summary` | Counts by status and category for a repository, and the AI models a scan of it would use. |
| `list_items` | Checklist items, filtered by status, category, a waiting proposal, or not evaluated yet. |
| `get_item` | One item with its evidence, pending proposal and history. |
| `propose_status` | Proposes Open, Not a finding or Not applicable for one rule, with citations. |
| `start_scan` | Starts an ASTRA scan of named rules, of what changed, or of everything. Needs a token that may start scans. |
| `list_scans` | The newest scans and agent reviews of a repository. |
| `get_scan` | A scan's progress, then its proposals and what it could not decide. |
| `stop_scan` | Stops a scan this token started. |

Lists come in pages: an answer with more to read carries `nextOffset`.

A repository is named by its full path as ASTRA shows it (`group/project`) or by its ID.

## Set up

1. In ASTRA, open **API tokens** and make a token. It is shown once. The token acts as you: it sees the teams you see, and it stops working when it expires, when you revoke it, or when your access is removed. Proposing needs the reviewer role in the repository's team. A token never has admin powers.

   **May start scans** is off unless you turn it on. A scan spends the AI provider's credits; an agent that reviews code itself does not need it. Such a token can have one unfinished scan in each repository at a time, within the token limits set in ASTRA.
2. Download the server from the same page, or from `<your ASTRA>/downloads/astra-mcp.mjs`. It is one file with no dependencies besides Node 22 or newer. After ASTRA is upgraded, download it again.

   To build it from this repository instead:

   ```sh
   pnpm install
   pnpm --filter @astra/mcp build
   # packages/mcp/dist/astra-mcp.mjs
   ```
3. Register it with your agent, giving the full path of the file you downloaded. It reads two environment variables: `ASTRA_URL` (where ASTRA is) and `ASTRA_TOKEN`. The API tokens page has the command ready to copy.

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

ASTRA's scans use one skill per family of rules, in `packs/asd/skills/`. Each is a folder with a `SKILL.md` that says where the evidence for those rules usually is and what counts as a finding. `get_rule` names the family a rule belongs to, and `get_review_method` returns that family's text, so an agent can follow the method ASTRA's own scans use with nothing to install.

To have the skills in your agent without ASTRA, copy them. For Claude Code, copy the folders into the project's `.claude/skills/` (or `~/.claude/skills/` for every project):

```sh
mkdir -p .claude/skills && cp -R /path/to/astra/packs/asd/skills/* .claude/skills/
```

Other agents that support skills take the same folders in their own skills directory.

## What a refusal looks like

`propose_status` comes back as an error, with nothing recorded, when:

- a citation's file is not at that commit, its lines are out of range, or the quote is not on those lines. The answer names each citation and what to do about it;
- Open or Not a finding has no citation;
- the token's owner is not a reviewer in that team, or cannot see the repository.

The commit has to be on the code host ASTRA is connected to, so push the branch first and pass it as `ref`. Not a finding on a CAT I rule is never proposed by an agent: the item is flagged for a person to decide.

## What has been tried

The downloaded server was run against a production build of ASTRA with a repository on github.com: reading rules and the checklist, proposing with good and bad citations, and starting, following and being refused a scan. The scan used a stand-in for the AI model. Claude Code registers the server and connects to it.

## Not proven yet

No coding agent has yet done a review from start to finish on its own with these tools, and `propose_status` has not been run against a real GitLab.
