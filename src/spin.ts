import { Sqlite, Variables } from "@fermyon/spin-sdk";
import { handle } from "./app";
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
      },
      async <T>(sql: string, ...args: (string | number)[]) =>
        db
          .execute(sql, args)
          .rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([k, v]) => [
                k,
                typeof v === "bigint" ? Number(v) : v,
              ]),
            ),
          ) as T[],
    ),
  );
});
