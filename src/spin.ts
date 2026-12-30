import { Sqlite, Variables } from "@fermyon/spin-sdk";
import { handle } from "./app";

// Integrations stay disabled until their Spin variables are set.
const optional = (name: string) => Variables.get(name) || undefined;
declare function addEventListener(
  name: "fetch",
  listener: (event: {
    request: Request;
    respondWith(response: Promise<Response>): void;
  }) => void,
): void;
addEventListener("fetch", (event) => {
  const db = Sqlite.openDefault();
  event.respondWith(
    handle(
      event.request,
      {
        ORG_NAME: Variables.get("org_name")!,
        MAIL_FROM: Variables.get("mail_from")!,
        APP_URL: Variables.get("app_url")!,
        DEFAULT_EVENT_ID: Variables.get("default_event_id")!,
        RESEND_API_KEY: optional("resend_api_key"),
        APP_KEY: optional("app_key"),
      },
      async <T>(sql: string, ...args: (string | number)[]) =>
        db.execute(sql, args).rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => [
              k,
              // The SDK reports SQL NULL as undefined.
              typeof v === "bigint" ? Number(v) : (v ?? null),
            ]),
          ),
        ) as T[],
    ),
  );
});
