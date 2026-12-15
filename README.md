# bayou

A workspace where AI agents do recurring work along flows that a human designs. See [primer.md](primer.md) for the idea and the concepts.

![The calorie project on the canvas](docs/canvas.png)

This repo holds:

| Folder | What it is |
| --- | --- |
| `core/` | The bayou server: text form of projects, flow engine, tables, MCP server, HTTP API. Nothing project-specific. |
| `canvas/` | The node-based web canvas for editing flows. |
| `projects/calories/` | The calorie-logging project (the MVP use case). Self-contained; it can move to its own repo unchanged. |
| `projects/global/` | Things shared by every project. |

## Run it locally

On a Mac, double-click `start-bayou.command`. A step-by-step guide, from installing Node to watching a flow run, is in [docs/getting-started.md](docs/getting-started.md).

Needs Node 22.18 or newer.

```bash
npm install
```

```bash
npm run build
```

```bash
npm start
```

The canvas is at http://127.0.0.1:4100/ and the MCP endpoint at http://127.0.0.1:4100/mcp. Data goes to `./data` (one SQLite file per project).

To use bayou from Claude Code in this repo, nothing else is needed: `.mcp.json` starts it as a local MCP server. For Claude Desktop, add the same command (`node core/src/cli.ts mcp`, run from this folder) as a local MCP server.

```bash
npm test
```

```bash
npm run check
```

`check` validates every project, including its table SQL.

## How an agent uses it

Four MCP tools. Replies are short plain text.

| Tool | Does |
| --- | --- |
| `enter(flow, data?)` | Starts a run of a flow, e.g. `calories.log`. Returns the run number and the first prompt step. |
| `next(run, choice?, data?)` | Finishes the current step and returns the next prompt step. Script steps in between run on the server and are never shown. |
| `read(run, thing, where?, limit?)` | Reads a thing the current step has access to. |
| `write(run, thing, data, key?)` | Writes one. For a table: adds a row, or updates the row with that key. |

What the agent gets for a step is its prompt, the text of the things it injects, a one-line description of the things it may access, and the data a preceding script step passed on. Nothing else about the flow is sent.

Each `enter` is its own run, so parallel or abandoned sessions never mix. A run that is idle for 24 hours expires. Runs are listed in the canvas.

## The text form of a project

A project is a folder. These files are the source of truth; the canvas reads and writes the same files, and saving from the canvas only touches files whose meaning changed.

```
projects/calories/
  project.yaml        prefix for step ids, time zone
  flows/log.yaml      one file per flow
  things/*.md         plaintext things
  tables/*.yaml       database tables
  scripts/*.mjs       code of script steps
  layout.json         canvas positions only
```

### Flows

```yaml
title: Chris ate something
entry: CAL-1                # or entries: {main: CAL-1, other: CAL-9}
steps:
  CAL-1:
    title: Record the meal
    prompt: |
      Work out what Chris ate ...
    inject: nutrition-rules # plaintext things added to the prompt
    access: meals           # things the agent may read and write in this step
    next: CAL-2
  CAL-2:
    script: day-closed.mjs  # a script step: runs with no model
    access: days
    next:
      - when: closed        # first transition whose condition holds is taken
        to: CAL-4
      - to: CAL-3
```

- Step ids are the project prefix plus a number. `npm run check` reports the mistakes.
- On a **script step**, `when` is a JavaScript expression over the script's output.
- On a **prompt step**, `when` is a label; the agent picks one with `next(run, "label")`.
- A step with no `next` ends the flow.

### Script steps

```js
export default ({ data, written, db, text, today, now, tz }) => {
  const day = db.days.get(today)
  return { closed: day.closed }   // passed to the next step as data
}
```

`db` holds the tables the step has access to (`find(where, {order, limit})`, `get(key)`, `insert(row)`, `update(key, patch)`). `written` holds the rows the agent saved during this run, by table. `text` holds accessible plaintext things. Scripts are synchronous; everything one traversal does to the database commits together or not at all.

### Tables

```yaml
key: day                    # omit for an automatic numeric id
columns:
  closed: boolean
  snapshot: json
  day_name: { type: text, as: "strftime('%w', day)" }   # calculated from the row
computed: |                 # rows merged in by key, recalculated on every read
  select day, sum(kcal) as kcal from meals group by day
```

`computed` is how a table follows other tables: `days` is current the moment a row is added to `meals`. Inside SQL, `val('thing', 'key')` reads a value from the `--- ... ---` block at the top of a plaintext thing, and `today()` is the current day in the project's time zone.

Changing a table definition adds columns in place. Stored data is never dropped.

## Hosting

bayou is one process and one data folder. The image contains the server, the canvas and the projects in this repo.

```bash
docker build -t bayou .
```

```bash
docker run -p 4100:4100 -v bayou-data:/data -e BAYOU_TOKEN=<long random value> bayou
```

bayou refuses to listen beyond localhost without `BAYOU_TOKEN`. Clients send it as `Authorization: Bearer <token>`, or in the address as `/t/<token>/mcp` when they cannot set a header. Put it behind HTTPS.

Settings: `BAYOU_WORKSPACE` (projects folder), `BAYOU_DATA` (databases), `HOST`, `PORT`, `BAYOU_TOKEN`.

Script steps are code that runs on the server. Anyone who can edit a project, on disk or through the canvas, can run code there, so the token protects the canvas as well.
