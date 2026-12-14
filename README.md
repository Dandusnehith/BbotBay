<div align="center">

<img src="static/brand.svg" alt="BbotBay" width="82">

# BbotBay

**A thoughtful desktop workspace for planning, research, and local AI.**

[![Tests](https://github.com/Dandusnehith/BbotBay/actions/workflows/tests.yml/badge.svg?branch=master)](https://github.com/Dandusnehith/BbotBay/actions/workflows/tests.yml)
[![Python](https://img.shields.io/badge/Python-3.11%2B-687a99)](https://www.python.org/)
[![Privacy](https://img.shields.io/badge/Storage-local--first-8a786d)](#privacy-and-security)

[Dashboard preview](docs/bbotbay-dashboard.png) · [Report a bug](https://github.com/Dandusnehith/BbotBay/issues)

</div>

BbotBay brings an AI helper, a video reference library, a content planner, browser checks, and everyday project tasks into one Windows app. It is local-first: your working database and local AI stay on your computer. An optional, private Supabase backup can save your video library and content plans to your account.

![BbotBay desktop dashboard](docs/bbotbay-dashboard.png)

## What you can do

| Workspace | Includes |
| --- | --- |
| **Dashboard** | A quick view of saved references, plans, tasks, and recent activity |
| **AI Assistant** | Chat with models running locally in Ollama |
| **Video Library** | Keep useful video links, notes, descriptions, and categories |
| **Content Planner** | Move plans from idea to draft, ready, and published; track a checklist |
| **Browser Testing** | Open a URL you own or are authorized to test once in Microsoft Edge |
| **Task Center** | Check a website or a local project and see its status |
| **Activity Logs** | Search and export a local history of app actions |
| **Cloud Backup** | Sign up or sign in with email, verify your address, and manually back up or restore your library and plans |
| **Appearance** | Choose a calm slate or warm light theme, accent, and display scale |

Cloud backup is optional. BbotBay does not upload AI conversations, browser paths, machine settings, local task history, or logs. Backups are private to the signed-in user and protected by PostgreSQL row-level security.

## Get started on Windows

1. Install [Python 3.11 or newer](https://www.python.org/downloads/), Microsoft Edge, and [Ollama](https://ollama.com/) if you want local AI.
2. Clone this repository and open PowerShell in its folder.
3. Install dependencies and start BbotBay:

   ```powershell
   python -m pip install -r requirements.txt
   python app.py
   ```

4. Open `http://127.0.0.1:8765`. Your app database is created locally on first launch.

To build the Windows executable, run `.\scripts\build.ps1`. The executable is written to `dist\BbotBay.exe`.

### Optional: set up email sign-in and cloud backup

The current project is wired to Supabase using a **publishable** client key. Publishable keys are intended for browser/client use; row-level security restricts every backup to its owner. Never put a database password, service-role key, or Supabase secret key in this app or in a public repository.

For your own Supabase project, set these environment variables before launching BbotBay:

```powershell
$env:SUPABASE_URL = "https://YOUR_PROJECT_REF.supabase.co"
$env:SUPABASE_PUBLISHABLE_KEY = "sb_publishable_..."
# Optional: public Cloudflare Turnstile site key. Keep its secret in Supabase only.
$env:SUPABASE_CAPTCHA_SITE_KEY = "YOUR_TURNSTILE_SITE_KEY"
python app.py
```

Then:

1. Link the Supabase CLI to a project you control with `supabase link --project-ref YOUR_PROJECT_REF`, then apply the migrations in order with `supabase db push --remote`. They create a private backup table with RLS and owner-only access, and restrict execution of the internal RLS event trigger when present.
2. In **Authentication → URL Configuration**, set the app site URL and allow the local callback `http://127.0.0.1:8765/`. Add `http://localhost:8765/` too if you use that hostname.
3. Keep email confirmations enabled. Configure a [custom SMTP provider](https://supabase.com/docs/guides/auth/auth-smtp) under **Authentication → SMTP Settings**, verify your sender domain's DNS records, and use a sender address on that domain. Supabase's default sender is for testing only; it is restricted to project team addresses and currently limited to two messages per hour.
4. For public sign-up, create a [Cloudflare Turnstile widget](https://developers.cloudflare.com/turnstile/get-started/) for the app's local hostname (`127.0.0.1`; add `localhost` if you use it), enable CAPTCHA under **Authentication → Bot and Abuse Protection**, and store the Turnstile **secret** in Supabase only. Set `SUPABASE_CAPTCHA_SITE_KEY` to the matching public site key before launching BbotBay; the app sends its token with sign-up, sign-in, and password-reset requests.
5. In BbotBay, open **Settings → Storage** to create an account. Follow the email link, sign in, then use **Back up workspace** or **Restore backup** when you choose.
6. Test email verification, password reset, CAPTCHA, and the RLS policies (`supabase/tests/workspace_snapshots_rls_test.sql`) before inviting users. Review Supabase Auth rate limits and monitor email delivery.

The hosted Supabase project used by the original build is only a development configuration; it does not have production SMTP or CAPTCHA configured. Before inviting public users, use a project you control, configure SMTP and abuse protections, and set your own project URL and publishable key. Never commit SMTP or CAPTCHA secret keys. Supabase configuration is not a substitute for an internet-facing deployment: the FastAPI app deliberately binds to loopback and its Edge/Ollama features require the user's PC.

## Privacy and security

- The FastAPI backend accepts loopback connections only. Do not expose it directly to the internet.
- The SQLite database and backups stay in the local `data` directory.
- Cloud backup is opt-in and limited to the video library and content plans.
- Each cloud backup is owned by a Supabase Auth user. PostgreSQL RLS is enabled, anonymous grants are revoked, and signed-in rows are constrained to `auth.uid()`.
- The app does not use a service-role key or database password.
- Browser checks open one page once, and should only be used on sites you own or are authorized to test.
- BbotBay does not automate views, engagement, fake accounts, CAPTCHA bypass, proxy rotation, or analytics manipulation.

## Development

```powershell
python -m pip install -r requirements.txt
python -m pytest tests -v
node --check static\app.js
```

For local Supabase development, install the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started), run `supabase start`, then `supabase db reset` and `supabase test db`. Email is captured in the local Supabase Inbucket interface rather than sent externally.

## Technology

Python · FastAPI · SQLite · Supabase Auth/Postgres · HTML · CSS · JavaScript · Selenium 4

Created by Dandusnehith at DS_DEX_DEV Studios.
