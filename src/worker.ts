import { handle } from "./app";
import type { Query } from "./db";
import { flushMail, queueTaxReport } from "./mail";
import type { Config } from "./views";
interface Database {
  prepare(sql: string): {
    bind(...args: (string | number)[]): { all<T>(): Promise<{ results: T[] }> };
  };
}
type Env = Config & { DB: Database };
const queries =
  (env: Env): Query =>
  async <T>(sql: string, ...args: (string | number)[]) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all<T>()
    ).results;

export default {
  fetch(request: Request, env: Env) {
    return handle(request, env, queries(env));
  },
  // Runs hourly to retry mail. The first run of each month sends the tax report.
  async scheduled(event: { scheduledTime: number }, env: Env) {
    const date = new Date(event.scheduledTime),
      q = queries(env);
    if (date.getUTCDate() === 1 && date.getUTCHours() === 12)
      await queueTaxReport(
        q,
        date.toISOString().slice(0, 19).replace("T", " "),
      );
    await flushMail(env, q);
  },
};
