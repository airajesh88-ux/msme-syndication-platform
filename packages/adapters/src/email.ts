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
