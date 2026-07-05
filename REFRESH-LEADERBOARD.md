# Refreshing the Product Leaderboard data

`product-leaderboard.html` reads a static snapshot, `leaderboard-data.json`, sitting next to it. There's no backend — refreshing the numbers means asking Claude Code (with the Shopify and Meta Ads connectors active) to re-run the pull below and overwrite the file.

## Ask Claude to do this

> "Refresh leaderboard-data.json using the steps in REFRESH-LEADERBOARD.md."

## What Claude actually runs

1. **Shopify catalog** — paginate `search_products` with `search_query: "status:active"`, `sort_key: "CREATED_AT"`, `reverse: true`, `first: 50`, following `pageInfo.endCursor` until `hasNextPage` is false. Collect `id`, `title`, `handle`, `createdAt`, `featuredMedia.preview.image.url` for every active product.

2. **30-day sales** — `run-analytics-query`:
   `FROM sales SHOW gross_sales, net_sales, orders GROUP BY product_title SINCE -30d UNTIL today ORDER BY net_sales DESC LIMIT 500`
   Match rows to Shopify products by title. Products not returned had zero sales in the window.

3. **Meta ad data**, ad account `1807274619955908` ("Lift Society"):
   - **Dedicated ads** — `ads_get_ad_entities` with `level: "ad"`, `fields: ["id","name","amount_spent","clicks","impressions","cpc","ctr","purchase_roas"]`, `date_preset: "last_30d"`, `limit: 1000`, no `breakdowns`. Match ad name to product title (strip suffixes like "— Copy", "- USA").
   - **Catalog ad** — same call with `breakdowns: ["product_id"]` added. Rows are `"<metaProductId>, <Product Title>"` — split on the first comma, sum spend/clicks/impressions per title across variants, recompute CPC/CTR from the summed totals. `purchase_roas` is never returned at this breakdown level — leave `roas: null`.
   - If a product appears in both, prefer the dedicated-ad numbers (`adType: "dedicated"`); otherwise `"catalog"`; otherwise `"none"`.

4. **Compute per product**: `ageDays`, `revenuePerDay` (`netSales / ageDays` if `ageDays < 15`, else `/ 30`), `winScore`, `verdict` — using the exact formulas embedded in `product-leaderboard.html` (`demandScore`, `paceScore`, `adEfficiencyScore`, `winScore`, `verdict` functions), so the shipped JSON and the page's live recompute always agree.

5. **Write** `leaderboard-data.json` at the repo root with `generatedAt` set to the current time, matching the schema already in the file (top-level `settings` object + `products` array).

The dashboard's "↻ Refresh Data" button just re-fetches this file — it does not call Shopify/Meta directly from the browser (no API secrets are ever exposed client-side).
