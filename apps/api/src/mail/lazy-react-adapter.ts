import type { MailerOptions, TemplateAdapter } from '@nestjs-modules/mailer';

/** Loads React and its email renderer with the first email instead of at boot, where they cost every instance memory whether or not it ever sends one. */
export class LazyReactAdapter implements TemplateAdapter {
  private adapter?: Promise<TemplateAdapter>;

  compile(
    mail: unknown,
    callback: (err?: unknown, body?: string) => unknown,
    options: MailerOptions,
  ): void {
    this.adapter ??= import('@webtre/nestjs-mailer-react-adapter').then(
      ({ ReactAdapter }) => new ReactAdapter(),
    );
    this.adapter.then(
      (adapter) => adapter.compile(mail, callback, options),
      callback,
    );
  }
}
