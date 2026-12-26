import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { apiReference } from '@scalar/nestjs-api-reference';
import type { Request, Response } from 'express';
import morgan from 'morgan';
import { configureApp } from './app.setup.js';
import { openApiConfig } from './lib/openapi.js';

const app = await NestFactory.create(AppModule, {
  bodyParser: false,
});
app.enableShutdownHooks();
app.use(morgan('dev'));
configureApp(app);

// Built on the first request: few instances are ever asked for it, and it would otherwise sit in every one's heap.
let document: OpenAPIObject | undefined;
// Where agents look for a spec; the web app's /openapi.json redirects here.
app.use('/openapi.json', (_req: Request, res: Response) => {
  document ??= SwaggerModule.createDocument(app, openApiConfig);
  res.json(document);
});
app.use(
  '/reference',
  apiReference({ url: '/openapi.json', theme: 'deepSpace' }),
);

app.enableCors({
  origin: (process.env.AUTH_TRUSTED_ORIGINS ?? 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  credentials: true,
});
const port = process.env.PORT ?? process.env.API_PORT ?? 3001; // Railway (and most PaaS) inject PORT; API_PORT stays for local dev.
await app.listen(port);
console.log(`Starting application on ${port}`);
