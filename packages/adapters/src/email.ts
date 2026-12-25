export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}
export interface EmailAdapter {
  readonly name: string;
  send(msg: EmailMessage): Promise<void>;
}
export interface SmsMessage {
  to: string;
  /** DLT-registered template id (India). */
  templateId: string;
  text: string;
}
export interface MessagingAdapter {
  readonly name: string;
  sendSms(msg: SmsMessage): Promise<void>;
}

export type OutboxSink = (row: { channel: "email" | "sms"; recipient: string; subject?: string; body: string }) => Promise<void>;

/** Mock email: writes to the synthetic outbox. Live provider plugs in behind the same interface. */
export class OutboxEmailAdapter implements EmailAdapter {
  readonly name = "outbox";
  constructor(private sink: OutboxSink) {}
  async send(msg: EmailMessage) {
    await this.sink({ channel: "email", recipient: msg.to.toLowerCase(), subject: msg.subject, body: msg.text });
  }
}

export class OutboxMessagingAdapter implements MessagingAdapter {
  readonly name = "outbox";
  constructor(private sink: OutboxSink) {}
  async sendSms(msg: SmsMessage) {
    await this.sink({ channel: "sms", recipient: msg.to, subject: msg.templateId, body: msg.text });
  }
}

/** Addresses that can never receive real mail (synthetic seed users, tests). They stay in the outbox. */
export function isReservedAddress(address: string): boolean {
  const domain = address.toLowerCase().split("@")[1] ?? "";
  return (
    /(^|\.)(test|example|invalid|localhost|local)$/.test(domain) ||
    /^example\.(com|net|org)$/.test(domain) ||
    /\.example\.(com|net|org)$/.test(domain)
  );
}

export interface LiveEmailConfig {
  provider: "brevo" | "resend";
  apiKey: string;
  from: string;
  fromName?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Real email over the provider's HTTPS API (no SDK). Brevo can send from a single verified
 * sender address, so it works without owning a domain; Resend needs a verified domain.
 */
export class HttpEmailAdapter implements EmailAdapter {
  readonly name: string;
  private readonly f: typeof fetch;
  constructor(private cfg: LiveEmailConfig) {
    this.name = cfg.provider;
    this.f = cfg.fetchImpl ?? fetch;
  }
  async send(msg: EmailMessage) {
    const fromName = this.cfg.fromName ?? "MSME Syndication";
    const res =
      this.cfg.provider === "brevo"
        ? await this.f("https://api.brevo.com/v3/smtp/email", {
            method: "POST",
            headers: { "api-key": this.cfg.apiKey, "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ sender: { email: this.cfg.from, name: fromName }, to: [{ email: msg.to }], subject: msg.subject, textContent: msg.text }),
          })
        : await this.f("https://api.resend.com/emails", {
            method: "POST",
            headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json" },
            body: JSON.stringify({ from: `${fromName} <${this.cfg.from}>`, to: [msg.to], subject: msg.subject, text: msg.text }),
          });
    // Never echo the key or the message body into an error.
    if (!res.ok) throw new Error(`Email provider ${this.cfg.provider} refused the message (HTTP ${res.status})`);
  }
}

/** Real addresses go to the live provider; synthetic ones stay in the outbox. */
export class RoutingEmailAdapter implements EmailAdapter {
  readonly name: string;
  constructor(private live: EmailAdapter, private outbox: EmailAdapter) {
    this.name = `${live.name}+outbox`;
  }
  async send(msg: EmailMessage) {
    if (isReservedAddress(msg.to)) return this.outbox.send(msg);
    return this.live.send(msg);
  }
}
