import nodemailer from 'nodemailer';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  sendMail(message: EmailMessage): Promise<void>;
  getOutbox?(): EmailMessage[];
}

export interface MailerConfig {
  mode: 'smtp' | 'console' | 'memory' | 'disabled';
  from: string;
  smtp?: {
    host?: string;
    port: number;
    secure: boolean;
    user?: string;
    pass?: string;
  };
}

export function createMailer(config: MailerConfig): Mailer {
  if (config.mode === 'disabled') {
    return {
      async sendMail(): Promise<void> {
        // Silent no-op for demo deployments: never sends mail or logs tokens.
      },
    };
  }

  if (config.mode === 'memory') {
    const outbox: EmailMessage[] = [];
    return {
      async sendMail(message: EmailMessage): Promise<void> {
        outbox.push(message);
      },
      getOutbox() {
        return outbox;
      },
    };
  }

  if (config.mode === 'console') {
    return {
      async sendMail(message: EmailMessage): Promise<void> {
        // Local development-only output; production enforces EMAIL_MODE=smtp.
        console.log(
          [
            '--- [DEV EMAIL] ---',
            `From: ${config.from}`,
            `To: ${message.to}`,
            `Subject: ${message.subject}`,
            message.text,
            '-------------------',
          ].join('\n'),
        );
      },
    };
  }

  if (!config.smtp?.host) {
    throw new Error('SMTP_HOST is required when EMAIL_MODE=smtp.');
  }

  const transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    ...(config.smtp.user
      ? {
          auth: {
            user: config.smtp.user,
            pass: config.smtp.pass ?? '',
          },
        }
      : {}),
  });

  return {
    async sendMail(message: EmailMessage): Promise<void> {
      await transporter.sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      });
    },
  };
}
