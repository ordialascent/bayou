# Getting started: run bayou locally and use it from Claude

At the end of this you will have bayou running on your Mac, Claude Desktop connected to it, and a meal logged through the `calories.log` flow, which you can watch on the canvas. Apart from one paste into Terminal, everything is clicking.

## 1. Install Node.js

bayou runs on Node.js 22.18 or newer. (If your Mac already has an older Node, leave it; bayou finds the new one.)

1. Open https://nodejs.org/dist/latest-v22.x/ and download the file whose name ends in **`.pkg`**.
2. Open it and click through the installer.

No Homebrew needed.

## 2. Get the latest bayou

You need the `mvp` branch of the repository. If you already cloned it into `~/Projects/bayou`, open **Terminal**, paste this line and press Return:

```bash
cd ~/Projects/bayou && git checkout mvp && git pull
```

If you have not cloned it yet, use **GitHub Desktop**: File → Clone Repository → `ordialascent/bayou`, then switch the current branch to `mvp`.

## 3. Start bayou

In Finder, open the `bayou` folder and double-click **`start-bayou.command`**.

A Terminal window opens and does the rest:

- The first time, it installs what bayou needs and builds the canvas (about a minute).
- If Claude Desktop is installed, it asks **"Connect bayou to it? [y/n]"**. Type `y` and press Return. It adds bayou to Claude Desktop's settings and keeps a backup of the old ones next to them (`claude_desktop_config.json.before-bayou`).
- It starts bayou and opens the canvas in your browser.

Keep that window open while you use bayou; closing it stops bayou. Next time, double-click the file again. If bayou is already running, it just opens the canvas.

If macOS refuses to open the file, right-click it, choose **Open**, then **Open** again.

## 4. Look around the canvas

- **White pills:** entry points, one per flow (`calories.log`, `calories.ask`, `calories.david`).
- **Blue boxes:** steps. A dashed outline means a script step, which runs without a model.
- **Mint shapes:** things. Cylinders are tables, rounded boxes are plaintext.
- **Arrows:** solid ones are transitions, dotted ones are inject and access, and the thick one shows that `days` updates automatically from `meals`.

Click something to see it in the side panel, and everything connected to it stays highlighted. Click an entry point to see its whole flow. Click empty canvas to see the project panel, which lists **Recent runs** and refreshes every 10 seconds.

## 5. Open Claude Desktop

If you said `y` in step 3, quit Claude Desktop completely (**Cmd+Q**, not just closing the window) and open it again. In a new chat, the tools menu should list **bayou** with four tools: enter, next, read, write.

Using **Claude Code** instead? Start `claude` inside the `bayou` folder and approve the `bayou` server it offers; `/mcp` shows it as connected.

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

To delete all logged data, close the bayou window, move the `data` folder inside `bayou` to the Bin, and double-click `start-bayou.command` again. Your flows are untouched; they live in `projects/`, not in `data/`.

## Using it from the phone or a scheduled agent

The Claude apps on the web and on your phone, and scheduled cloud agents, connect from Anthropic's servers, so they cannot reach bayou on your computer. They need bayou on a public address, either through a tunnel for testing or on a server. See **Hosting** in the [README](../README.md#hosting). Always set `BAYOU_TOKEN` before bayou is reachable from outside.

## If something goes wrong

| Problem | Fix |
| --- | --- |
| The window says bayou needs Node.js 22.18 | Do step 1, then double-click `start-bayou.command` again. |
| Claude Desktop does not show bayou | Quit it with Cmd+Q and reopen it. If it still is not there, double-click `start-bayou.command` and answer `y` again. Desktop's log for bayou is `~/Library/Logs/Claude/mcp-server-bayou.log`. |
| Claude Code does not list bayou in `/mcp` | Start `claude` from inside the `bayou` folder. If you declined the server earlier, run `claude mcp reset-project-choices` and start again. |
| Claude says a project "has problems" | Click empty canvas: the **Checks** section names each problem. Usually a step points to a step or thing that no longer exists. |
