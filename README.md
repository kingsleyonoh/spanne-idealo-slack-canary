# Spanne Slack canary

A GitHub Action that checks up to 5 of your products on idealo every morning and posts to Slack when a competitor undercuts you or the cheapest offer moves. On quiet days it posts nothing.

It calls the [Spanne API](https://spanne.dev/docs/api?ref=github) once per product: 5 products a day is about 150 results a month, €0.45 at €0.0030 per result. New accounts start with free results. Live pricing, trial eligibility and monthly monitoring plans: [https://spanne.dev/#price](https://spanne.dev/?ref=github#price) (live markets: `GET https://api.spanne.dev/v1/countries`).

## Set it up

1. Click **Use this template** on GitHub (or copy `canary.mjs`, `products.txt` and `.github/workflows/spanne-slack-canary.yml` into a repository you have).
2. Put your products in `products.txt`, one per line: an EAN-12/13/14, an idealo product ID from the end of an offers page address, or `ean:<digits>` for EAN-8 (bare 8-digit numbers are treated as idealo product IDs; `id:<digits>` also forces a product ID).
3. Add two repository secrets:
   - `SPANNE_API_KEY`: sign up at [spanne.dev](https://spanne.dev/?ref=github).
   - `SLACK_WEBHOOK_URL`: a Slack [incoming webhook](https://api.slack.com/messaging/webhooks) for the channel.
4. Optional repository variables:
   - `SPANNE_OWN_SHOP_ID`: your idealo shop ID. With it, the canary reports your rank and how far you are above the cheapest offer.
   - `SPANNE_COUNTRY`: `de`, `at`, `fr`, `it`, `es` or `uk` (default `de`).
5. Run the workflow once by hand from the Actions tab.

## What it posts

```
Spanne canary, idealo de:
• *Example drill 18V*: you're #3 at 74.90 EUR, 6.00 EUR above shop-a.example at 68.90 EUR with shipping.
• *Example drill 18V*: cheapest moved from 69.90 EUR to 68.90 EUR (shop-a.example at 68.90 EUR with shipping).
```

Prices are delivered totals, item plus shipping. The last run's cheapest prices are kept in the Actions cache, so "moved" compares with the day before.

## Run it locally

```bash
SPANNE_API_KEY=sk_spanne_... node canary.mjs
```

Without `SLACK_WEBHOOK_URL` the message is printed. Without a key, only the public demo product in `products.txt` answers. Node 18 or newer, no packages.

## Building this for clients?

Agencies and plugin developers can join the [Spanne partner programme](https://spanne.dev/partners?ref=github): 30% of what each shop you bring pays, or results wholesale at €1.50 per 1,000 to resell.

## Licence

MIT, see [LICENSE](LICENSE).

Spanne only reads prices. It never changes yours. B2B only; Spanne is an independent service and is not affiliated with idealo.
