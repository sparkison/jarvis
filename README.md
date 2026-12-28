<h1><img src="frontend/public/favicon.svg" alt="" width="40" align="top"> Jarvis</h1>

A self-hosted dashboard for what a household costs to run: utilities, water use, and any other regular bill. Runs as a single Docker container.

- **Dashboard:** cost per month by service, this year against earlier ones, bills that haven't been entered, and jumps worth a look.
- **Bills:** a year at a glance, one column per service. Select an amount to change it, or a gap to fill it in. See what changed against the year before, or lay up to three other years over one, for all bills or a single service. Bills can be entered ahead, through the end of next year, and one that hardly changes can be repeated into later empty months. Months can have notes.
- **Scan a bill:** choose a PDF or take a photo, and the service, month, amount, usage and rates are filled in to check before saving. Charges that follow usage, such as percentage riders and taxes, are counted into the price per unit, and one-time credits are left out. PDFs are read by the server and photos in the browser (a PDF reads far more reliably); bills aren't sent to anyone else. The file is kept with the bill.
- **Rates:** fixed fees plus any number of tiers, each set with a start month, so old bills keep their old prices. Predicts bills, checks the ones that arrive, and answers "what would 15,000 gallons cost?"
- **Billing cycle:** from meter readings, where the next bill is heading and how much is left before the next tier.
- **Smart meters:** import a CSV of water or energy use. Date and usage columns are recognised by their titles. Tested with Bluebot's export (FloDash, 10-minute interval). Days add up from one export to the next, so overlapping files are fine.
- **Google Sheets:** import years of history from link-shared sheets, into this household or a new one.
- **Weather:** give the household a town and the dashboard shows the forecast, with the rain that fell and the rain on its way. It comes from [Open-Meteo](https://open-meteo.com/), which needs no key and is only told the town.
- **More than one household:** add another in Settings, and a switcher appears at the top. Each has its own services, bills, rates, meter and currency. The password is shared: anyone who can open Jarvis can see every household.

Services, units, rates, billing delay and currency are all settings, so none of it is tied to one town or provider.

## Screenshots

The household, providers and amounts are made up.

![Dashboard: weather, cost per month by service, things worth a look, and this year against the last](docs/screenshots/dashboard.webp)

| Bills | Comparing years |
| --- | --- |
| ![A year of bills, one column per service](docs/screenshots/bills.webp) | ![Three years laid over each other, with a table by month](docs/screenshots/compare.webp) |

| Water use, rates and the next bill | Reading a bill |
| --- | --- |
| ![The billing cycle, tiered rates, gallons per day from the meter, and use per month](docs/screenshots/usage.webp) | ![A bill read from a PDF, with its charges and the price per kWh](docs/screenshots/scan.webp) |

| Light theme | Settings, with two households |
| --- | --- |
| ![The dashboard in the light theme](docs/screenshots/dashboard-light.webp) | ![Households, services and the Google Sheets import](docs/screenshots/settings.webp) |

On a phone, the tabs move to a bottom bar:

<p>
  <img src="docs/screenshots/mobile-dashboard.webp" alt="Dashboard on a phone" width="260">
  &nbsp;
  <img src="docs/screenshots/mobile-compare.webp" alt="Comparing years on a phone" width="260">
  &nbsp;
  <img src="docs/screenshots/mobile-usage.webp" alt="Water use on a phone" width="260">
</p>

## Run it

```sh
cp .env.example .env   # set a password if you like
docker compose up -d
```

Open `http://<your-server>:7220`. Everything is stored in `./data`; back that folder up. Updating from a version without households keeps a copy of the old database there, as `jarvis-before-households.db`.

| Variable | Default | |
|---|---|---|
| `PORT` | `7220` | Port to open it on, if another app has that one |
| `ADMIN_PASSWORD` | *(none)* | Password for making changes and opening attached bills |
| `PRIVATE` | `false` | Ask for the password before showing anything |
| `TZ` | UTC | Time zone, e.g. `America/Denver` |

It's meant for a home network. Don't expose it to the internet without authentication in front, such as Cloudflare Access.

### In dash-manager

[dash-manager](https://github.com/sparkison/dash-manager) runs Jarvis next to other dashboards in one container, with updates at the press of a button. Paste `https://github.com/sparkison/jarvis` under **Add an app** on its admin page.

To move an existing Jarvis there, stop it and copy its `data` folder to dash-manager's `data/apps/jarvis` before installing.

## Google Sheets layout

Share each sheet as "anyone with the link can view" and paste the links in Settings, choosing which household they belong to. Tabs are recognised by their headers:

- **A year of bills:** the tab is named after the year. The first column is `Month` (Jan, Feb…), then one column per service. A column named `kWh`, `therms`, `ccf` or `Gal. (1k)` is the usage of the service before it.
- **A water cycle:** the tab is named after the month ("Sep 2026"), with `Date` and `Current Reading` (in thousands of gallons), and the rates in the columns beside them.

When a sheet's rates reproduce a real bill to the cent they're used, and rates that contradict the bills are left out. Importing again only adds what's missing: anything Jarvis already has stays as it is, and bills whose amount differs in the sheet are listed after the import.

## Development

```sh
cd backend && uv venv --seed --python 3.12 .venv && .venv/bin/pip install -r requirements-dev.txt
DATA_DIR=../data .venv/bin/uvicorn app.main:app --reload --port 7220   # API on :7220

cd frontend && npm install && npm run dev   # app on :5173, using that API
```

Without [uv](https://docs.astral.sh/uv/), use `python3.12 -m venv .venv` instead.

Checks: `ruff check` in the root, `pytest` in `backend`, and `npm run lint`, `npm test` and `npm run build` in `frontend`.

For another API port, change `--port` and start the app with `JARVIS_API=http://localhost:<port> npm run dev`.

If `.venv` fails with "No module named 'encodings'", it was made without uv from a Python that uv installed. `uv venv --clear --seed --python 3.12 .venv` repairs it.

The rate arithmetic exists twice, in `backend/app/rates.py` and `frontend/src/lib/costs.ts`, so previews are instant. Both are tested with the same cases.

The UI is React + Vite + Tailwind with [shadcn/ui](https://ui.shadcn.com) and [lucide](https://lucide.dev) icons.

### Releases

Every push to `main` is tested, checked for known vulnerabilities, and published as the `latest` Docker image. A version tag also makes a release, with the bundle that dash-manager installs:

```sh
git tag v1.2.3 && git push origin v1.2.3
```

The version in the footer comes from that tag. To try a build in dash-manager before releasing it, build the frontend, run `scripts/bundle.sh`, and choose the file it makes under **Install from a file**.

## License

[MIT](LICENSE) © 2026 [sparkison](https://github.com/sparkison)
