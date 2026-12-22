import { handle } from "./app";
import type { Config } from "./views";
interface Database {
  prepare(sql: string): {
    bind(...args: (string | number)[]): { all<T>(): Promise<{ results: T[] }> };
  };
}
export default {
  fetch(request: Request, env: Config & { DB: Database }) {
    return handle(
      request,
      env,
      async <T>(sql: string, ...args: (string | number)[]) =>
        (
          await env.DB.prepare(sql)
            .bind(...args)
            .all<T>()
        ).results,
    );
  },
};
