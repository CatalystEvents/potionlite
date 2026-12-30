import { bindings, defineConfig, triggers } from "cf/config";

export const databaseId = "70de2192-cb1f-48f2-a7ee-2bda220d5d32";
export default defineConfig(({ mode }) => {
  const local = mode === "development";
  const showcase = !local || process.env.POTION_SHOWCASE === "1";
  return {
    worker: {
      name: "potionlite",
      entrypoint: "src/worker.ts",
      compatibilityDate: "2026-12-01",
      workersDev: false,
      previewUrls: false,
      domains: local ? [] : ["potionlite.sparkatl.xyz"],
      triggers: [triggers.scheduled({ schedule: "0 * * * *" })],
      env: {
        ORG_NAME: bindings.text(
          showcase ? "Lantern Lake Arts Collective" : "Organization",
        ),
        MAIL_FROM: bindings.text(
          showcase ? "hello@example.org" : "contact@example.org",
        ),
        APP_URL: bindings.text(
          local
            ? "http://localhost:" + (process.env.POTION_PORT ?? "8787")
            : "https://potionlite.sparkatl.xyz",
        ),
        DEFAULT_EVENT_ID: bindings.text(showcase ? "17" : "1"),
        // The ticket service. In production, store TICKETBREW_SECRET with `cf workers secrets`.
        ...(process.env.TICKETBREW_URL
          ? { TICKETBREW_URL: bindings.text(process.env.TICKETBREW_URL) }
          : {}),
        ...(local && process.env.TICKETBREW_SECRET
          ? { TICKETBREW_SECRET: bindings.text(process.env.TICKETBREW_SECRET) }
          : {}),
        ...(local && process.env.GATE_ADMIN_PASSWORD
          ? {
              GATE_ADMIN_PASSWORD: bindings.text(
                process.env.GATE_ADMIN_PASSWORD,
              ),
            }
          : {}),
        // Local testing only. In production use the admin panel or `cf workers secrets`.
        ...(local
          ? Object.fromEntries(
              [
                "APP_KEY",
                "STRIPE_SECRET_KEY",
                "STRIPE_WEBHOOK_SECRET",
                "STRIPE_API_BASE",
                "SALES_TAX_RATE",
                "STRIPE_FEE_PERCENTAGE",
                "STRIPE_FEE_FLAT",
              ].flatMap((name) =>
                process.env[name]
                  ? [[name, bindings.text(process.env[name]!)]]
                  : [],
              ),
            )
          : {}),
        DB: bindings.d1({ name: "potionlite-demo", id: databaseId }),
      },
    },
  };
});
