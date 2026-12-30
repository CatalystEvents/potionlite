import type { Query } from "./db";
import type { Config } from "./views";

type Message = {
  email: string;
  subject: string;
  body: string;
  attempts: number;
  created_at: string;
};
/** Deliver mail queued by database triggers. Each message is claimed before it is sent. */
export async function flushMail(config: Config, q: Query) {
  await q("DELETE FROM mail_queue WHERE created_at<datetime('now','-1 day')");
  if (!config.RESEND_API_KEY || !config.MAIL_FROM) return;
  for (let batch = 0; batch < 10; batch++) {
    const messages = await q<Message>(
      "DELETE FROM mail_queue WHERE id IN (SELECT id FROM mail_queue ORDER BY id LIMIT 100) RETURNING email,subject,body,attempts,created_at",
    );
    if (!messages.length) return;
    let ok = false;
    try {
      const response = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + config.RESEND_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          messages.map((m) => ({
            from: config.MAIL_FROM,
            to: [m.email],
            subject: m.subject,
            text: `${m.body}\n\n${config.ORG_NAME}\n${config.APP_URL}`,
          })),
        ),
        redirect: "manual",
      });
      ok = response.ok;
    } catch {}
    if (!ok) {
      console.error("Potion could not deliver queued mail");
      await q(
        `INSERT INTO mail_queue(email,subject,body,attempts,created_at)
 SELECT value->>'$.email',value->>'$.subject',value->>'$.body',(value->>'$.attempts')+1,value->>'$.created_at'
 FROM json_each(?) WHERE value->>'$.attempts'<4`,
        JSON.stringify(messages),
      );
      return;
    }
  }
}

/** The original's monthly command: last month's totals for each accountant. */
export async function queueTaxReport(q: Query, now: string) {
  await q(
    `WITH period AS (SELECT date(?,'start of month','-1 month') a,date(?,'start of month') b),
 sums AS (SELECT coalesce(sum(total-coalesce(tax,0)),0) revenue,coalesce(sum(tax),0) tax
 FROM orders,period WHERE created_at>=a AND created_at<b)
 INSERT INTO mail_queue(email,subject,body,created_at)
 SELECT u.email,'Sales tax report for '||strftime('%m/%Y',a),
 printf('Revenue: $%.2f%sSales tax collected: $%.2f',revenue,char(10),tax),?
 FROM users u,period,sums WHERE u.deleted_at IS NULL AND instr(','||u.role||',',',accountant,')`,
    now,
    now,
    now,
  );
}
