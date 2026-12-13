/**
 * Email over SMTP (nodemailer). Works with any mailbox that offers SMTP; for
 * Gmail use smtp.gmail.com:465 with an App Password (a normal password is
 * refused once 2-Step Verification is on).
 */

import nodemailer from "nodemailer";

export class SmtpEmail {
  constructor(cfg) {
    this.from = cfg.from || cfg.user;
    this.to = cfg.to;
    this.transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure, // true for 465, false for 587 (STARTTLS)
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 20_000,
    });
  }

  async send({ subject, text, html }) {
    await this.transport.sendMail({ from: this.from, to: this.to, subject, text, html });
  }
}
