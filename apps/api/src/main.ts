// Telemetry has to patch http, pg and the rest before Nest pulls them in, hence two imports in order. Loading it costs tens of megabytes, so only an instance that exports anything does.
if (
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||
  process.env.PYROSCOPE_SERVER_ADDRESS
) {
  await import('./instrumentation.js');
}
await import('./server.js');
