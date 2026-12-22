import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import {
  EMAIL_TEMPLATE_RENDERER,
  type EmailRenderContext,
  type MailTemplate,
} from '@openora/core/contracts';
import { createDefaultEmailTemplateRenderer } from '@openora/core/mail';
import { globalStore } from './global-store.js';

type RenderedWith = { template: MailTemplate; context: EmailRenderContext | undefined };

const RENDER_CONTEXT_STORE = Symbol.for('openora.testing.render-context');
const isRenderedWithList = (value: unknown): value is RenderedWith[] => Array.isArray(value);
const rendered = globalStore(RENDER_CONTEXT_STORE, isRenderedWithList, (): RenderedWith[] => []);

export const renderedWith = (key: MailTemplate['key']) =>
  rendered.filter((entry) => entry.template.key === key);

export const resetRenderContexts = () => {
  rendered.length = 0;
};

export default {
  id: 'testing-render-context',
  dependsOn: ['mail'],
  register(ctx) {
    ctx.provide(EMAIL_TEMPLATE_RENDERER, () => {
      const renderer = createDefaultEmailTemplateRenderer();
      return {
        render(template, locale, recipientName, antiPhishingCode, context) {
          rendered.push({ template, context });
          return renderer.render(template, locale, recipientName, antiPhishingCode);
        },
      };
    });
  },
} satisfies Plugin<CoreTokenCatalog>;
