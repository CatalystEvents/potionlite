import type { Config } from "./views";
import type { Query } from "./db";

export type Context = {
  req: Request;
  config: Config;
  q: Query;
  user: {
    id: number;
    email: string;
    event_id: number;
    admin: number;
    gate: number;
    role?: string;
    ticketing?: "off" | "simple" | "native" | "ticketbrew";
  };
  now: string;
  /** The event's IANA time zone. */
  tz?: string;
  /** Audit details, recorded after a successful management write. */
  record?: number;
  changes?: Record<string, unknown>;
  path: string;
  form: URLSearchParams;
  render(title: string, body: string, status?: number): Response;
  redirect(path: string): Response;
};
