# Nadi Digital Service

Production readiness checklist:

- Rotate any Supabase, Flutterwave, Termii, Reloadly, what3words, Resend, or Quidax keys that were ever stored locally or shared outside the deployment secret manager.
- Configure production `FRONTEND_URL` / `CORS_ORIGINS`, `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_WEBHOOK_SECRET`, `RESEND_API_KEY`, `QUIDAX_API_KEY`, and `QUIDAX_WEBHOOK_SECRET` on the backend host. Include `https://nadi-digital.vercel.app` in the backend CORS origins.
- On Render, set `FLUTTERWAVE_SECRET_KEY` to the Flutterwave **secret** key (not the public or encryption key), and `QUIDAX_API_KEY` to an active Quidax secret key with sub-account and deposit-address access. Use keys for the same mode/account as the provider dashboard, without quotes or trailing whitespace. Redeploy after changing environment variables. Provider 401 responses cannot be fixed by a database migration or frontend rebuild.
- Confirm account generation with a BVN-verified test user and crypto address generation in the provider sandbox before enabling deposits. Do not display or share provider keys in logs or support tickets.
- Configure the Quidax callback URL as `/api/v1/webhooks/quidax`, and use a fresh random signing secret in both Quidax and `QUIDAX_WEBHOOK_SECRET`. The API key and webhook secret are separate values.
- Configure production `VITE_API_BASE_URL`, `VITE_WS_URL`, `VITE_FLUTTERWAVE_PUBLIC_KEY`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` on the frontend host.
- Run every Supabase migration in `nadi-backend/supabase/migrations` before accepting users or money movement.
- Deploy migration `00016_pin_reset_challenges.sql` before the matching backend release; the old PIN-reset codes in profile preferences are removed by that migration.
- Customer crypto deposits require Quidax-linked addresses. Do not use previously configured shared admin wallet addresses for customer deposits; reconcile any historical payments manually.
- Crypto trading now requires fresh Quidax order-book data. Order-book prices are not guaranteed fills; verify treasury execution and slippage controls in the provider sandbox before enabling live trading.
- Verify the release with:
  - `npm.cmd test -- --runInBand` from `nadi-backend`
  - `npm.cmd audit --audit-level=moderate` from `nadi-backend`
  - `npm.cmd run lint` from `app`
  - `npm.cmd run build` from `app`
  - `npm.cmd audit --audit-level=moderate` from `app`
