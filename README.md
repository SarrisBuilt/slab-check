# Slab Check

**Self-hosted trading card pre-grader. Measure centering for free, then get an approximate PSA estimate from your own photos.**

[![Node >= 24](https://img.shields.io/badge/Node-%3E%3D24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Zero npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-92e393)](#development--tests)
[![Docker Ready](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](#run-with-docker)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Slab Check helps you decide which cards deserve a closer look before you pay for grading. It runs on your own machine, keeps your photos there, and talks only to the AI providers you choose, on your own API keys, through a CLI signed in to your subscription, or both. No account, no subscription, no `npm install`.

> **Approximate estimates only.** Slab Check is not affiliated with, endorsed by or connected to PSA. It never predicts or guarantees a grade.

![Slab Check mobile interface with a made-up card: photos and the coverage bar, the centering ruler, and an approximate PSA estimate with its blind spots and the calibration log](docs/images/ui-strip.jpg)

---

## An Honest Pre-Grader

Photos cannot replace a grader with the card in hand, so the app says what it does not know.

- **A range, not a verdict:** every result is stamped "Approximate PSA Estimate" and shown as a range such as `Approx. 8 - 9`.
- **Centering is measured, not guessed:** a ruler in the browser gives left/right and top/bottom ratios and the best grade PSA's published centering limits still allow. That ceiling can only lower an estimate, never raise it.
- **The weakest pillar decides:** centering, corners, edges and surface each get their own range, and the lowest one sets the result. This is the app's own rule of thumb, not a PSA formula.
- **No pinpoint 10 from thin evidence:** with only two flat photos, or with blur or glare, a single-number 9 or 10 is widened to a range.
- **Blind spots are listed:** each result has a "What Could Not Be Verified From These Photos" box.
- **A calibration log:** enter the real PSA grade later and see how close the estimate came.

The guidance is about condition only. Before you submit, compare recent raw and graded sales and add up the grading fees.

## Why More Photos Help

A flat photo hides most of what costs a card its grade. A card can have up to 16 photos:

| Photo | What it helps to spot |
|---|---|
| **Front and back, flat** (required) | Centering, stains, obvious corner and edge wear |
| **Angled front or back** (30 to 45 degrees under a lamp) | Gloss scratches, print lines, dimples, dents |
| **Side / edge profile** | Warping, bowing, dents, creases, lifting layers |
| **Corner close-up** | Whitening, softening, fraying, dings |

The **Photo Coverage** bar goes from *Baseline* (front and back) through *Standard* (at least one detail shot) to *Thorough* (an angled shot, a side shot and a corner close-up). More coverage gives the check more evidence. It does not promise a better or a narrower grade.

All of a card's photos go to the AI in one request. With many large high-detail photos, some API providers can hit their per-request size limit; removing a few extra shots fixes it.

---

## Quickstart (30 seconds)

### Run directly with Node 24+

```bash
git clone https://github.com/SarrisBuilt/slab-check.git
cd slab-check
cp .env.example .env
npm start
```

This works natively on **Linux, macOS and Windows**, with API keys and with the subscription CLIs. On Windows use PowerShell or a command prompt, and `copy` instead of `cp`; WSL is not needed.

Open **http://localhost:3034**. The centering ruler works right away. For the AI inspection, turn on a [subscription CLI](#subscription-mode-cli-no-api-key) under **Settings**, or add an API key to `.env` and restart.

### Run with Docker

A container listens on the network, so Slab Check asks for a password and a list of allowed addresses before it starts. Put these in `.env`:

```env
APP_PASSWORD=choose-a-strong-password
ALLOWED_HOSTS=localhost:3034
```

Then start it:

```bash
mkdir -p data
docker compose up -d --build
```

Open **http://localhost:3034**. The container runs as the non-root user `1000`. If it cannot write to `./data`, run `sudo chown 1000:1000 data`.

---

## Centering-Only Free Mode

Without an AI provider, everything except the AI inspection works: add cards, take photos, measure centering and see the PSA centering ceiling. It costs nothing and sends nothing anywhere.

Each side has two lines to place, and the ruler shows the same legend above the photo:

- **Outer line (cyan):** on the physical outside edge of the card, where the cardboard ends.
- **Inner line (gold):** on the inside edge of the outer border, where the colored border ends and the inner graphic frame starts.

The ruler compares left with right and top with bottom border width. Use the straighten slider for a tilted photo, the magnifier and the nudge buttons (one photo pixel per tap) for the last bit. Take the photo straight on if you can. For a card shot at an angle, **Flatten angled photo** first: put a pin on each corner of the card, and measure on the flattened picture. Only the ruler uses that picture; the photo itself stays as it is.

The limits, as of 2026-12-30, from [PSA's grading standards](https://www.psacard.com/gradingstandards). PSA calls them approximate and also weighs eye appeal.

| Grade | Front, up to | Back, up to |
|---|---|---|
| 10 | 55/45 | 75/25 |
| 9 | 60/40 | 90/10 |
| 8 | 65/35 | 90/10 |
| 7 | 70/30 | 90/10 |
| 6 | 80/20 | 90/10 |
| 5 and 4 | 85/15 | 90/10 |
| 3 | 90/10 | 90/10 |

Anything worse than 90/10 keeps the ceiling at 3 and warns about an off-center (OC) qualifier. Borderless and full-art cards can be marked as such; no ceiling applies to them.

---

## AI Inspection (Bring Your Own Key)

Fill in one provider in `.env`, or several and name them, to switch between them in the app:

```env
AI_API_PROVIDERS=gemini,openai
GEMINI_API_KEY=your-key-here
OPENAI_API_KEY=your-other-key-here
```

With several keys and no name in `AI_API_PROVIDERS` or `AI_PROVIDER`, AI inspection stays off: the app does not guess whom to bill.

| Provider | Settings | Default model | Rough cost per run |
|---|---|---|---|
| Gemini API | `GEMINI_API_KEY` | `gemini-3.5-flash-lite` | about $0.01 |
| OpenAI API | `OPENAI_API_KEY` | `gpt-6-luna` | under $0.01 |
| Anthropic API | `ANTHROPIC_API_KEY` | `claude-sonnet-4-6` | about $0.03 to $0.10 |
| Ollama, LM Studio, OpenRouter, others | `AI_BASE_URL`, `AI_MODEL`, optional `AI_API_KEY` | none, set `AI_MODEL` | yours |

These models are only where each provider starts. Switch to another one, or add and remove model IDs of your own, in **Settings**, without editing `.env` or restarting. See [Choose a Model](#choose-a-model).

Ollama, or another free server on this machine:

```env
# A local model, which costs nothing per run
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=your-vision-model
AI_COST_PER_EVAL_USD=0
```

OpenRouter, or another paid service:

```env
AI_BASE_URL=https://openrouter.ai/api/v1
AI_MODEL=provider/vision-model
AI_API_KEY=your-key-here
# Blank on purpose: these runs cost money, so they count against MONTHLY_BUDGET_USD.
AI_COST_PER_EVAL_USD=
```

Every model you offer has to be able to read pictures. Small local models often miss light wear, so treat their results with extra care.

**Spend guard.** `MONTHLY_BUDGET_USD` (10 by default) reserves the estimated cost in the local database before every request and stops sending when the month would go over. Each run counts at the price of the model picked for it, more effort reserves more, and a model without a known price counts at a high estimate. With `AI_BASE_URL`, every run counts at a high estimate until you set `AI_COST_PER_EVAL_USD`. That includes servers on your own machine, because a local gateway can pass requests on to a paid service. That one price then counts for every model in `AI_MODELS` and every model you add in Settings, so use the dearest one's, and set `0` only when all of them are really free. With the other three, a model you add in Settings that is not in the app's price list counts at the high estimate, whatever your provider really charges. The guard is a careful local estimate from public prices of 2026-12-30, not a bill, and it cannot see other uses of your key. Set a limit in your provider's console as well.

---

## Choose a Model

All seven providers (three subscription CLIs + four HTTP API / local server options) live in one **Settings** dialog, including model, effort, and adding or removing custom API model IDs without restarting:

![Slab Check AI provider Settings dialog showing all three connected subscription CLIs with toggles, all four API and local server options, active provider, model and effort pickers, and the Add a model by its ID control](docs/images/settings-ui.png)

The **Provider**, **Model** and **Effort** lists above the *Run Approximate Grade* button set who inspects the card, and how hard it thinks. Provider shows when more than one is on, Effort when there is more than one to choose from. One that is on and cannot be used right now is greyed out, with the reason. Run the same card twice and compare: every result, and every entry in the evaluation history, names the model and the effort that made it.

| Provider | Models | Effort |
|---|---|---|
| `gemini` | `gemini-3.5-flash-lite` | default, minimal, low, medium, high |
| | `gemini-3.8-flash` | default, low, medium, high |
| `openai` | `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.2-sol` | default, low, medium, high, xhigh |
| `anthropic` | `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-sonnet-5-6`, `claude-opus-5-6` | default, low, medium, high, xhigh, max |
| | `claude-sonnet-4-6` | default, low, medium, high, max |
| | `claude-haiku-4-5` | none |
| `openai-compatible` | only what you set in `.env` or add in Settings | default, low, medium, high, xhigh |
| `agy` | every Gemini model your plan has, read from the tool itself | part of the model's name |
| `claude` | `sonnet`, `opus` | default, low, medium, high, xhigh, max. Starts at high |
| | `haiku` | none |
| `codex` | the tool's own list of models, else `gpt-6-astra` and `gpt-5.6-luna` | default, low, medium, high, xhigh, max, and ultra for `gpt-6-astra`. Starts at medium |

`default`, shown as *Provider default*, sends no effort at all, so the provider decides. It is where a run starts unless the table says otherwise.

For an API provider, the table is only what comes with the app. In **Settings**, pick the provider, type a model ID and press *Add & use*: it is saved, becomes the default, and is in every list at once, without a restart. *Remove this model* takes one away again that was added there. If it was the default, runs pause until you pick another one.

You can also add models in `.env`, separated by commas. That is the only way for the subscription CLIs. The app cannot know what a model of yours takes, so it offers `default` only, or with `openai-compatible` the list above. `AI_CUSTOM_EFFORTS=low,high` says it yourself, and a provider may refuse one that it does not know. The full names of the `anthropic` models above work with `claude` too, with their own efforts.

```env
AI_MODELS=first-model,second-model
```

- **Settings has the default**, the *active provider*, with its model and effort for new runs. It always lists all seven providers: one that is off, not connected, not set or left out by `.env` is greyed out and says why. Until you save one there, `AI_PROVIDER`, `AI_MODEL` and `AI_EFFORT` in `.env` are the default. A CLI that was the default stays it when you take its name out of `.env`, until you name another one in `AI_PROVIDER` or in Settings. Each browser also remembers its own last pick.
- **With several providers,** `AI_MODEL`, `AI_MODELS` and `AI_EFFORT` belong to the default one in `.env`. The others have their own: `CLAUDE_MODEL`, `CODEX_MODELS`, `OPENAI_EFFORT` and so on, also for a CLI next to an API key. When `.env` turns on no provider at all, the general ones belong to the CLI whose models they name (`opus` is Claude's), and if the names do not say, to the default in Settings.
- **The server decides:** it turns away any provider, model or effort that is not in the list, so a new model has to be added first. Whether your key or plan includes a model shows when you run it.
- **No quiet switch:** when the default is turned off, signed out or gone from `.env`, runs pause and say why. The app never moves on to another provider or an API key by itself.
- **Dearer models and more effort cost more.** With an API key, each run counts against `MONTHLY_BUDGET_USD` at the price of its own model. High effort gets more time and more room to think.

---

## Subscription Mode (CLI, No API Key)

Already signed in to one of these command-line tools? Slab Check can ask it instead of using an API key, or next to one. Sign in to the tool first, then open **Settings** in the app. It shows which tools are connected, and each has a switch. No restart needed.

Or name them in `.env`:

```env
AI_SUB_PROVIDERS=claude,codex
```

| Name | Tool | Default model | Tested with | Program setting |
|---|---|---|---|---|
| `agy` | Antigravity CLI | `Gemini Helium (High)` | 1.6.7 | `AGY_BIN` |
| `claude` | Claude CLI | `sonnet` | 2.1.330 | `CLAUDE_BIN` |
| `codex` | Codex CLI | `gpt-6-astra` | 0.154.0 | `CODEX_BIN` |

- **Off until you turn it on:** a CLI is never used because it happens to be installed. A switch in Settings wins over `.env`, also after a restart. When there is no default yet, the first one you turn on becomes the default.
- **The connection check sends no question** and uses none of your plan. It asks each tool about its options, its sign-in and its models. The app never shows your account.
- **Another model:** pick it [in the app](#choose-a-model). For `agy` it has to be one of its Gemini models, because it bills other makers' models by use. Its Orchestrator models are refused: they run several agents with tools.
- **Quota guard for `agy`:** before every run Slab Check reads what is left of the subscription and refuses at `AGY_QUOTA_RESERVE` (0.03, which is 3%, by default) or when it cannot read it. `0` holds nothing back, but the reading still has to work. `AGY_REQUIRE_TIER` limits runs to a plan whose id contains that text.
- **Runs on Linux, macOS and Windows, directly with Node.** The Docker image does not contain these tools or your sign-in, so Docker is for API keys and AI servers.

**Security and billing, plainly:**

1. **Subscription sign-ins only.** Slab Check passes a tool no API key and no password. Before every run it also checks how the tool is signed in, and sends nothing when that is an API key, cannot be read, or is a plan it does not know. For `codex`, the sign-in in `auth.json` (in `CODEX_HOME` or `~/.codex`) has to be a regular file that only you can read (`chmod 600`), neither it nor a folder above it may be a link, and it has to last longer than the run.
2. **Tools are turned off, but this is not a sandbox.** Each run gets its own temporary folder and no tools, and is stopped as soon as it starts one. A version that lacks one of the options for this is not used at all. Your own hooks, settings files and rules, such as `CLAUDE.md` and `AGENTS.md`, are left out as well. The program itself still runs as your user on your machine.
3. **Cost is not tracked here.** `MONTHLY_BUDGET_USD` covers API keys only. A subscription can have paid overage or prepaid credits turned on; check that with the provider.
4. **Follow each provider's terms** for using a subscription this way.

**On macOS:** Codex may keep its sign-in in the keychain, where Slab Check cannot read it. Put `cli_auth_credentials_store = "file"` in `~/.codex/config.toml`, then run `codex login` again.

**On Windows:**

- **Finding the tool:** folders in `PATH` are searched in order, and `.exe` comes before `.cmd`. A `.cmd` file is never run itself: when npm, pnpm or yarn wrote it for a Node program, Slab Check starts that program directly. One that sets variables such as `NODE_PATH`, as pnpm often does, or that starts an `.exe`, is not accepted.
- **When Settings says "Set its path in .env"**, or the tool is not in `PATH`, set `AGY_BIN`, `CLAUDE_BIN` or `CODEX_BIN` to the full path of the `.exe` file or of the Node script (`.js`, `.mjs` or `.cjs`), without quotes: `CLAUDE_BIN=C:\Program Files\Claude\claude.exe`. Network folders (`\\server\share`) are not accepted.
- **Keeping hold of the tool:** each one runs in a Windows job object, so that whatever it starts ends with it. Node cannot make one, so Slab Check starts one hidden Windows PowerShell, which comes with Windows, and compiles a small helper there with `Add-Type` when a tool is first used. Where a virus scanner or a company policy blocks that, no tool is started, Settings says "Blocked on this computer", and the server log says why. API keys work all the same.
- **Who can read your files:** there is no `chmod 600`. Your sign-ins, photos and database are protected by the permissions of the folder they are in, so keep Slab Check and its data inside your own user profile, on an NTFS drive.
- **`agy`:** neither Slab Check nor Node may be in a folder with `%`, `!`, `&` or `^` in its path. The check that refuses its tools cannot be started safely from there, so nothing is sent.

When a tool cannot be ended, or cannot be shown to be the one Slab Check started, for example because the server was killed at the very moment it started it, the folder of that run stays in `data/tmp` and is looked at again at the next start. It can hold the photos of that run and a copy of the `codex` sign-in. Once no such tool is running any more, you can delete it.

---

## On Your Phone

By default Slab Check listens on `127.0.0.1` only. As soon as other devices can reach it, it needs `APP_PASSWORD`.

### Option 1: Trusted home Wi-Fi (fastest)

Put your computer's network address in `.env`:

```env
HOST=192.168.1.50
APP_PASSWORD=choose-a-strong-password
```

Open **http://192.168.1.50:3034** on your phone. The camera buttons work over plain HTTP. The traffic is not encrypted, so do this on a private network only.

### Option 2: Private HTTPS with Tailscale Serve, Caddy or nginx (recommended)

Keep Slab Check on loopback and let a proxy on the same machine handle HTTPS:

```env
HOST=127.0.0.1
TRUST_PROXY=1
APP_PASSWORD=choose-a-strong-password
ALLOWED_HOSTS=cards.example.com
```

- **Tailscale Serve:** `tailscale serve --bg 3034`, with your `name.tailnet.ts.net` address in `ALLOWED_HOSTS`
- **Caddy:** `cards.example.com { reverse_proxy 127.0.0.1:3034 }`
- **nginx:** pass on `Host`, `X-Forwarded-Proto` and `X-Forwarded-For`, and set `client_max_body_size 20m;`

Only a proxy that connects from this same machine is trusted. Behind such a proxy, run Slab Check with Node directly; the bundled Compose file publishes a bridge port, which does not count as loopback.

**Add it to your home screen** from the browser menu to open it like an app. The sun or moon button in the header switches between the dark and the light theme; each browser remembers its own choice.

---

## Privacy & Security

- **Your data stays with you:** photos and `slab.db` live in `./data`. There are no analytics and no servers in between.
- **What is sent:** when you run an evaluation, its photos with their labels, the card's name, category, set, year and finish, and the measured centering go straight to the provider you chose, or to the CLI you chose, which sends them to its own provider. Your notes and the calibration log are never sent.
- **Location data removed:** the browser redraws each photo before the upload, which drops the camera's GPS and other metadata.
- **Closed by default:** a strict list of allowed `Host` names (against DNS rebinding), same-origin checks on every change, a strict content security policy, uploads checked by their bytes, and size limits on every route.
- **Password:** `scrypt`, signed `HttpOnly` cookies, and a lockout after 8 wrong tries in 15 minutes per address or 60 per hour in all. A restart signs everyone out.
- **Keys:** they are read from `.env` only, sent only to their own provider, never follow a redirect, are never passed to a subscription CLI, and are removed from every error message.

---

## Configuration (`.env`)

Real environment variables win over `.env`.

| Variable | Default | Description |
|---|---|---|
| `AI_PROVIDER` | *(first in `AI_SUB_PROVIDERS`, then in `AI_API_PROVIDERS`, then found by key)* | The default provider: `gemini`, `openai`, `anthropic` or `openai-compatible` (also `compatible`, `local`), or a subscription CLI: `agy` (also `antigravity`), `claude` (also `claude-cli`), `codex` (also `codex-cli`). |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | *(empty)* | The key of the provider you use. |
| `AI_BASE_URL`, `AI_API_KEY` | *(empty)* | Address and optional key of an OpenAI-compatible server. |
| `AI_API_PROVIDERS` | *(empty)* | Several API providers to switch between in the app, separated by commas. Each needs its key. |
| `AI_MODE` | *(empty)* | `subscription` leaves every API key out, also one that `AI_API_PROVIDERS` names. `api` makes the first API provider the default, before a CLI in `AI_SUB_PROVIDERS`; without an API key, or with several and no name, AI inspection stays off and no CLI steps in. `AI_PROVIDER` has to be of the same kind. |
| `AI_SUB_PROVIDERS` | *(empty)* | Subscription CLIs that start turned on, separated by commas. The switches in Settings win over it. `AI_SUB_PROVIDER` works too. |
| `AI_MODEL` | *(by provider)* | The model of the default provider. Required with `AI_BASE_URL`. |
| `AI_MODELS` | *(empty)* | More models to [choose from in the app](#choose-a-model), separated by commas. Up to 50 in all, those added in Settings included, 120 characters each. |
| `AI_EFFORT` | *(by model)* | The effort a run starts with, for the models that take it. |
| `AI_CUSTOM_EFFORTS` | *(empty)* | The efforts that models you add yourself take, separated by commas: `default`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`. Changes nothing for a model the app knows. |
| `<NAME>_MODEL`, `<NAME>_MODELS`, `<NAME>_EFFORT`, `<NAME>_CUSTOM_EFFORTS` | *(empty)* | The same four for one provider: `GEMINI`, `OPENAI`, `ANTHROPIC`, `COMPATIBLE`, `AGY`, `CLAUDE` or `CODEX`. They win over the general ones. |
| `AI_OUTPUT_MODE` | `auto` | For `AI_BASE_URL`: `auto`, `json_schema`, `json_object` or `prompt`. |
| `AI_COST_PER_EVAL_USD` | *(estimated)* | For `AI_BASE_URL`: dollars per request, the same for every model. Set `0` for a free local model; blank counts at a high estimate. |
| `AGY_BIN`, `CLAUDE_BIN`, `CODEX_BIN` | `agy`, `claude`, `codex` | The CLI program: a name found in `PATH` or a full path. On Windows the full path of the `.exe` file or of the Node script. |
| `AGY_QUOTA_RESERVE` | `0.03` | For `agy`: share of the subscription to leave untouched, 0 to 0.95. `0` holds nothing back. |
| `AGY_REQUIRE_TIER` | *(empty)* | For `agy`: run only on a plan whose id contains this text. |
| `MONTHLY_BUDGET_USD` | `10` | Local monthly spend limit for API keys. `0` turns it off. |
| `HOST`, `PORT` | `127.0.0.1`, `3034` | Where the server listens. |
| `ALLOWED_HOSTS` | *(empty)* | Extra addresses you type in the browser, separated by commas. Required with `HOST=0.0.0.0`. |
| `APP_PASSWORD` | *(empty)* | 8 characters or more. Required when other devices can reach the server. |
| `ALLOW_UNAUTHENTICATED_LAN` | `0` | `1` skips the password on a network. Not recommended. |
| `TRUST_PROXY` | `0` | `1` behind an HTTPS proxy on this same machine. |
| `DATA_DIR` | `./data` | Where the database and the photos are kept. It may be a link to another place, but the `photos` folder in it may not. |

---

## Development & Tests

```bash
npm test
```

The tests use Node's own test runner with stand-ins for every provider and CLI: no key, no account, no network, no cost. GitHub runs them on Linux, macOS and Windows for every push to `main` and every pull request (`.github/workflows/ci.yml`).

- `src/psa.mjs`: centering limits, photo coverage and the estimate rules. The browser ruler loads this same file.
- `src/ai.mjs`: the four HTTP provider adapters and the spend guard.
- `src/config.mjs`: `.env`, and what each provider offers. `src/routes.mjs`: what is turned on, the default, and the check of every pick.
- `src/cli-providers.mjs`: the three subscription CLIs. `src/cli-exec.mjs` finds, starts and stops them on each system, on Windows with `src/windows-jobs.mjs`. `src/agy-gate.mjs` refuses the tools of `agy`.
- `src/paths.mjs`: whether a file is really inside a folder, also through links.
- `src/prompts.mjs`: the prompt, the answer schema and its checks.
- `src/pricing.mjs`: the dated price table.

## Disclaimer

PSA is a trademark of its owner and is named here only to describe its public grading scale. Slab Check is an independent project. Its results are approximate, made from photos, and are not grading, appraisal or financial advice.

## License

[MIT](LICENSE)
