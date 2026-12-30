// Shared HTTP adapter for Cloud Run and Lambda Web Adapter. Keep state outside containers.
import { handle } from "./app";
import { libsql } from "./libsql";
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
  RESEND_API_KEY: Bun.env.RESEND_API_KEY,
  APP_KEY: Bun.env.APP_KEY,
  TICKETBREW_URL: Bun.env.TICKETBREW_URL,
  TICKETBREW_SECRET: Bun.env.TICKETBREW_SECRET,
  GATE_ADMIN_PASSWORD: Bun.env.GATE_ADMIN_PASSWORD,
};
const { query } = libsql(required("LIBSQL_URL"), Bun.env.LIBSQL_TOKEN);
Bun.serve({
  port: Number(Bun.env.PORT ?? 8080),
  fetch: (req) => handle(req, config, query),
});
