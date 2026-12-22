// Shared HTTP adapter for Cloud Run and Lambda Web Adapter. Keep state outside containers.
import { handle } from "./app";
import type { Query } from "./db";
function required(name: string) {
  const value = Bun.env[name];
  if (!value) throw Error("Missing " + name);
  return value;
}
const config = {
  ORG_NAME: required("ORG_NAME"),
  MAIL_FROM: required("MAIL_FROM"),
  APP_URL: required("APP_URL"),
  DEFAULT_EVENT_ID: required("DEFAULT_EVENT_ID"),
  // Integrations stay disabled until these are set.
  STRIPE_SECRET_KEY: Bun.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: Bun.env.STRIPE_WEBHOOK_SECRET,
  SALES_TAX_RATE: Bun.env.SALES_TAX_RATE,
  STRIPE_FEE_PERCENTAGE: Bun.env.STRIPE_FEE_PERCENTAGE,
  STRIPE_FEE_FLAT: Bun.env.STRIPE_FEE_FLAT,
  RESEND_API_KEY: Bun.env.RESEND_API_KEY,
  APP_KEY: Bun.env.APP_KEY,
};
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/" +
  encodeURIComponent(required("CF_ACCOUNT_ID")) +
  "/d1/database/" +
  encodeURIComponent(required("D1_DATABASE_ID")) +
  "/query";
const token = required("D1_API_TOKEN");
const query: Query = async <T>(sql: string, ...params: (string | number)[]) => {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql, params }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw Error("D1 request failed");
  const data = (await res.json()) as {
    success: boolean;
    result: { success: boolean; results: T[] }[];
  };
  if (!data.success || !data.result[0]?.success) throw Error("D1 query failed");
  return data.result[0].results;
};
Bun.serve({
  port: Number(Bun.env.PORT ?? 8080),
  fetch: (req) => handle(req, config, query),
});
