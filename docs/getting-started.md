# Getting started: run bayou locally and use it from Claude

This takes about 15 minutes. At the end you will have bayou running on your computer, Claude connected to it, and a meal logged through the `calories.log` flow, which you can watch on the canvas.

The steps are written for a Mac. Windows notes are in brackets.

## 1. Install Node

bayou needs Node.js 22.18 or newer. Check what you have:

```bash
node -v
```

If it is missing or older, install the current LTS version from https://nodejs.org (or `brew install node` if you use Homebrew), then run `node -v` again.

## 2. Get the code

The repository is private, so you need to be signed in to GitHub (GitHub Desktop or the `gh` command both work).

```bash
git clone https://github.com/ordialascent/bayou.git
```

```bash
cd bayou
```

```bash
git checkout mvp
```

## 3. Install and build

```bash
npm install
```

```bash
npm run build
```

Check that the calorie project is valid. It should print `calories: ok`.

```bash
npm run check
```

## 4. Start bayou and open the canvas

```bash
npm start
```

Leave this terminal open; bayou runs as long as it does. Open http://127.0.0.1:4100 in your browser.

What you see:

- **White pills:** entry points, one per flow (`calories.log`, `calories.ask`, `calories.david`).
- **Blue boxes:** steps. A dashed outline means a script step, which runs without a model.
- **Mint shapes:** things. Cylinders are tables, rounded boxes are plaintext.
- **Arrows:** solid ones are transitions, dotted ones are inject and access, and the thick one shows that `days` updates automatically from `meals`.

Click something to see it in the side panel, and everything connected to it stays highlighted. Click an entry point to see its whole flow. Click empty canvas to see the project panel, which lists **Recent runs** and refreshes every 10 seconds.

## 5. Connect Claude

Pick one. Both talk to the same data as the canvas.

### Option A: Claude Code

In a **second** terminal, in the `bayou` folder:

```bash
claude
```

Claude Code finds `.mcp.json` in the folder and asks whether to use the project's MCP server `bayou`. Approve it. To confirm, type `/mcp`: `bayou` should be listed as connected.

### Option B: Claude Desktop

1. Find the full paths you need. In the `bayou` folder, run:

   ```bash
   pwd
   ```

   ```bash
   which node
   ```

   (Windows: `cd` and `where node`.)

2. In Claude Desktop, open **Settings → Developer → Edit Config**. This opens `claude_desktop_config.json`. Add bayou, replacing both example paths with the ones from step 1:

   ```json
   {
     "mcpServers": {
       "bayou": {
         "command": "/opt/homebrew/bin/node",
         "args": [
           "/Users/you/bayou/core/src/cli.ts", "mcp",
           "-w", "/Users/you/bayou/projects",
           "-d", "/Users/you/bayou/data"
         ]
       }
     }
   }
   ```

   If the file already has an `mcpServers` section, add the `"bayou": { ... }` entry inside it.

   The full path to `node` matters: Claude Desktop does not see your terminal's settings, so a plain `"node"` often is not found.

3. Quit Claude Desktop completely (Cmd+Q, not just closing the window) and open it again. In a new chat, the tools menu should list `bayou` with four tools: enter, next, read, write.

## 6. Log a meal

In Claude Code or a new Claude Desktop chat, write something like:

> I just had a banana and a 170 g Fage Total 5% yogurt.

Claude sees in bayou's tool list that `calories.log` is the flow for "Chris ate something" and enters it. If it does not, say: *"Log this with bayou."*

What happens, step by step:

1. Claude calls `enter("calories.log")` and gets only the first step: the instructions, the nutrition rules, and the right to write to `meals`.
2. It looks the nutrition values up online and saves one row to `meals`.
3. It calls `next`. The script step `CAL-2` runs inside bayou, checks whether the day is already closed, and hands back today's numbers.
4. Claude gets the confirm step and answers with what it logged and your remaining budget for today.

Claude will ask for permission before each bayou tool call unless you allow them for the session. Allowing them is fine: bayou can only touch its own data.

Now look at the canvas: click empty space for **Recent runs**, which shows the run and the path it took (`CAL-1 → CAL-2 → CAL-3`). Click the `meals` table to see the row, and `days` to see today's totals.

## 7. Try the other flows

**Ask what fits:**

> Can I still have a Snickers today?

Claude enters `calories.ask`, looks the Snickers up, reads today's row from `days` and tells you how much fits. Nothing is logged.

**Be David:** normally a scheduled agent runs this every night at 21:00. To try it now:

> Enter calories.david in bayou and do what it says. Instead of sending a push notification, just show me the message.

This **closes today**. Log another meal afterwards and you get the hotfix branch: Claude tells you the day was already closed and how the total and the debt changed compared with what David reported.

## 8. Change a flow

Either way works, and both edit the same files in `projects/calories/`:

- **On the canvas:** click a step, change its prompt in the side panel, then **Save** (or Cmd+S).
- **In the files:** for example, open `projects/calories/things/david-persona.md` in any editor and save.

The next time Claude enters a flow, it gets the new version. No restart is needed.

To change the daily budget or protein target, edit the two numbers at the top of `projects/calories/things/budget-rules.md`. The `days` table, past days included, follows immediately.

## 9. Start over

To delete all logged data, stop bayou (Ctrl+C in its terminal) and remove the `data` folder:

```bash
rm -rf data
```

Then run `npm start` again. Your flows are untouched; they live in `projects/`, not in `data/`.

## Using it from the phone or a scheduled agent

The Claude apps on the web and on your phone, and scheduled cloud agents, connect from Anthropic's servers, so they cannot reach bayou on your computer. They need bayou on a public address, either through a tunnel for testing or on a server. See **Hosting** in the [README](../README.md#hosting). Always set `BAYOU_TOKEN` before bayou is reachable from outside.

## If something goes wrong

| Problem | Fix |
| --- | --- |
| `npm start` says the port is in use | Start on another port: `npm start -- -p 4200`, and open that port in the browser. |
| An error mentioning `.ts` files or `node:sqlite` | Your Node is older than 22.18. Update it (step 1). |
| The canvas says it is not built yet | Run `npm run build`. |
| Claude Desktop does not show bayou | Check the paths in the config, use the full path to `node`, and quit Desktop fully. Its log is in `~/Library/Logs/Claude/mcp-server-bayou.log`. |
| Claude Code does not list bayou in `/mcp` | Start `claude` from inside the `bayou` folder. If you declined the server earlier, run `claude mcp reset-project-choices` and start again. |
| Claude says a project "has problems" | Run `npm run check`; it names each problem. Usually a step points to a step or thing that no longer exists. |
